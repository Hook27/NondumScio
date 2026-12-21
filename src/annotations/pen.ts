import type { Point, Rect, Size } from './geometry';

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

/** De afstand van punt `p` tot het lijnstuk van `a` naar `b`. */
function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t =
    length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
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
export function simplify(points: readonly Point[], tolerance = PEN_TOLERANCE): Point[] {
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
export type CurveSegment = { c1: Point; c2: Point; to: Point };
export type Curve = { start: Point; segments: CurveSegment[] };

const between = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

/**
 * De vloeiende lijn door de punten van een streep: van het midden van het ene lijnstuk naar het
 * midden van het volgende, met het punt ertussen als stuurpunt; het eerste en laatste stuk lopen
 * tot het begin- en eindpunt zelf. Elk stuk is als kubische bocht geschreven (een kwadratische
 * bocht met stuurpunt q heeft stuurpunten op 2/3 van begin en eind naar q). Zo tekenen SVG en PDF
 * precies dezelfde lijn: PDF kent geen kwadratische bocht.
 */
export function penCurve(points: readonly Point[]): Curve {
  const start = points[0] ?? { x: 0, y: 0 };
  const segments: CurveSegment[] = [];
  const straight = (from: Point, to: Point) => segments.push({ c1: from, c2: to, to });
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
