import { HANDLES, type Handle } from '../lib/handles';
import type { Rotation } from '../pages/plan';
import { fromDisplay, toDisplay, type Point, type Rect, type Size } from './geometry';

/**
 * Rekenwerk voor de pen: een streep uit de vrije hand is een rij punten (in punten, in de
 * basisstand van de pagina). Op het scherm en in de PDF wordt die als dezelfde vloeiende lijn
 * getekend (zie `penCurve`).
 */

/**
 * Hoe ver (in punten) een punt van de lijn tussen zijn buren mag liggen om toch weggelaten te
 * worden (zie `simplify`): een tiende millimeter, kleiner dan je bij het tekenen kunt zien.
 */
export const PEN_TOLERANCE = 0.3;

/** Een punt van een streep; met een stylus ook hoe hard je drukte (0 tot 1, zie `pressure`). */
export type PenPoint = Point & { pressure?: number };

/**
 * Hoe zwaar een verschil in druk telt bij het vereenvoudigen: zoveel punten (halve dikte) scheelt
 * het bij de dikste pen (6 punten, van 30 tot 170 %). Zo blijft ook een punt staan waar alleen de
 * dikte verandert.
 */
const PRESSURE_WEIGHT = (6 * 1.4) / 2;

/** Het kleinste vak dat alle punten omvat. */
export function penBounds(points: readonly Point[]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { x, y } of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Een punt binnen de pagina gehouden. */
export function clampPoint({ x, y }: Point, page: Size): Point {
  return {
    x: Math.min(Math.max(x, 0), page.width),
    y: Math.min(Math.max(y, 0), page.height),
  };
}

/**
 * De afstand van punt `p` tot het lijnstuk van `a` naar `b`. Met druk telt ook hoeveel de dikte daar
 * scheelt met een lijn die gelijkmatig van `a` naar `b` verloopt.
 */
function distanceToSegment(p: PenPoint, a: PenPoint, b: PenPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t =
    length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  const distance = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  if (p.pressure === undefined || a.pressure === undefined || b.pressure === undefined) {
    return distance;
  }
  const expected = a.pressure + t * (b.pressure - a.pressure);
  return Math.max(distance, PRESSURE_WEIGHT * Math.abs(p.pressure - expected));
}

/**
 * Minder punten, zonder zichtbaar verschil. Eerst de knikken (Ramer-Douglas-Peucker): een punt
 * dat minder dan `tolerance` van de lijn tussen de punten eromheen ligt, valt weg; begin en eind
 * blijven altijd. Zonder herhaalde aanroep (een lange streep zou anders te diep gaan).
 *
 * Daarna blijven ook de punten direct naast elke knik. De vloeiende lijn (zie `penCurve`) rondt een
 * knik af tot halverwege de stukken ernaast: zonder die buren zijn die stukken lang, en wordt een
 * scherpe hoek een ruime bocht. Met de buren blijft de bocht zo krap als tijdens het tekenen.
 */
export function simplify(points: readonly PenPoint[], tolerance = PEN_TOLERANCE): PenPoint[] {
  if (points.length <= 2) return [...points];
  const corners = new Array<boolean>(points.length).fill(false);
  corners[0] = true;
  corners[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let farthest = -1;
    let distance = tolerance;
    for (let i = first + 1; i < last; i++) {
      const d = distanceToSegment(points[i]!, points[first]!, points[last]!);
      if (d > distance) {
        distance = d;
        farthest = i;
      }
    }
    if (farthest === -1) continue;
    corners[farthest] = true;
    stack.push([first, farthest], [farthest, last]);
  }
  const keep = [...corners];
  for (let i = 1; i < points.length - 1; i++) {
    if (corners[i]) {
      keep[i - 1] = true;
      keep[i + 1] = true;
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Eén stuk van de lijn: een kubische bocht met twee stuurpunten naar `to`. */
export type CurveSegment = { c1: PenPoint; c2: PenPoint; to: PenPoint };
export type Curve = { start: PenPoint; segments: CurveSegment[] };

const between = (a: PenPoint, b: PenPoint, t: number): PenPoint => {
  const point = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  if (a.pressure === undefined || b.pressure === undefined) return point;
  return { ...point, pressure: a.pressure + (b.pressure - a.pressure) * t };
};

/**
 * De vloeiende lijn door de punten van een streep: van het midden van het ene lijnstuk naar het
 * midden van het volgende, met het punt ertussen als stuurpunt; het eerste en laatste stuk lopen
 * tot het begin- en eindpunt zelf. Elk stuk is als kubische bocht geschreven (een kwadratische
 * bocht met stuurpunt q heeft stuurpunten op 2/3 van begin en eind naar q). Zo tekenen SVG en PDF
 * precies dezelfde lijn: PDF kent geen kwadratische bocht. De druk verloopt op dezelfde manier mee.
 */
export function penCurve(points: readonly PenPoint[]): Curve {
  const start = points[0] ?? { x: 0, y: 0 };
  const segments: CurveSegment[] = [];
  const straight = (from: PenPoint, to: PenPoint) => segments.push({ c1: from, c2: to, to });
  if (points.length <= 2) {
    straight(start, points[1] ?? start);
    return { start, segments };
  }
  let from = start;
  for (let i = 1; i < points.length - 1; i++) {
    const q = points[i]!;
    const to = between(q, points[i + 1]!, 0.5);
    segments.push({ c1: between(from, q, 2 / 3), c2: between(to, q, 2 / 3), to });
    from = to;
  }
  straight(from, points[points.length - 1]!);
  return { start, segments };
}

/** De lijn als SVG-pad, met de punten eerst omgerekend door `map` (bijvoorbeeld naar het scherm). */
export function penPath(points: readonly Point[], map: (point: Point) => Point = (p) => p): string {
  const { start, segments } = penCurve(points.map(map));
  const n = (value: number) => String(Math.round(value * 100) / 100);
  const p = ({ x, y }: Point) => `${n(x)} ${n(y)}`;
  return [`M${p(start)}`, ...segments.map(({ c1, c2, to }) => `C${p(c1)} ${p(c2)} ${p(to)}`)].join(
    '',
  );
}

/* Vergroten en verkleinen met de greepjes */

/**
 * Een streep die in een richting minder dan 4 punten beslaat (zoals `MIN_DRAW`), is in die richting
 * (vrijwel) recht: daarin valt niets te rekken.
 */
export const STRAIGHT = 4;

/** De omvang van de streep zoals je hem op het scherm ziet (in punten, met de extra draaiing). */
function shownBounds(points: readonly Point[], base: Size, extra: Rotation): Rect {
  return penBounds(points.map((point) => toDisplay(base, extra, point)));
}

/**
 * De greepjes van een streep: dezelfde acht als bij een vak, behalve de zijgreepjes in een richting
 * waarin hij recht is (zie `STRAIGHT`), want daar valt niets te rekken. Genoemd naar het scherm.
 */
export function penHandles(points: readonly Point[], base: Size, extra: Rotation): Handle[] {
  const { width, height } = shownBounds(points, base, extra);
  return HANDLES.filter(
    (handle) =>
      !((handle === 'e' || handle === 'w') && width < STRAIGHT) &&
      !((handle === 'n' || handle === 's') && height < STRAIGHT),
  );
}

/**
 * De punten van een streep, met één greepje `delta` verschoven (in punten, zoals op het scherm).
 * De overkant blijft staan en alle punten schuiven naar verhouding mee. Een zijgreepje rekt in één
 * richting; een hoekgreepje houdt de verhouding gelijk (een handtekening trekt niet scheef): de
 * richting die het meest verandert, bepaalt de maat. Voorbij de overkant gesleept, spiegelt de
 * streep in die richting. Het greepje heet naar wat je ziet, dus het rekenen gaat op het scherm
 * (met de extra draaiing) en het resultaat terug naar de basisstand.
 */
export function resizeStroke(
  points: readonly PenPoint[],
  handle: Handle,
  delta: Point,
  base: Size,
  extra: Rotation,
): PenPoint[] {
  const box = shownBounds(points, base, extra);
  /** Per richting: het vaste punt en de factor; `null` als dit greepje die richting niet verandert. */
  const axis = (low: boolean, high: boolean, start: number, size: number, move: number) => {
    if (!low && !high) return null;
    if (size < STRAIGHT) return { fixed: start, factor: null };
    // Het vaste punt is de overkant; de versleepte kant komt `move` verder te liggen.
    return low
      ? { fixed: start + size, factor: (size - move) / size }
      : { fixed: start, factor: (size + move) / size };
  };
  const x = axis(handle.includes('w'), handle.includes('e'), box.x, box.width, delta.x);
  const y = axis(handle.includes('n'), handle.includes('s'), box.y, box.height, delta.y);
  let fx = x?.factor ?? 1;
  let fy = y?.factor ?? 1;
  if (x && y) {
    // Een hoek: één maat voor beide richtingen, die van de grootste verandering, met per richting
    // zijn eigen teken (spiegelen). Een rechte richting telt niet mee.
    const candidates = [x.factor, y.factor].filter((f): f is number => f !== null);
    const leading = candidates.reduce((a, b) => (Math.abs(b - 1) > Math.abs(a - 1) ? b : a), 1);
    const sign = (f: number | null) => (f !== null && f < 0 ? -1 : 1);
    fx = sign(x.factor) * Math.abs(leading);
    fy = sign(y.factor) * Math.abs(leading);
  }
  return points.map((point) => {
    const shown = toDisplay(base, extra, point);
    const to = fromDisplay(base, extra, {
      x: x ? x.fixed + (shown.x - x.fixed) * fx : shown.x,
      y: y ? y.fixed + (shown.y - y.fixed) * fy : shown.y,
    });
    // De druk blijft: de dikte verandert niet mee.
    return { ...point, ...to };
  });
}
