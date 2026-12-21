import type { Point } from './geometry';
import { penCurve, type CurveSegment, type PenPoint } from './pen';

/**
 * Drukgevoeligheid: met een stylus wordt een streep van de pen dikker als je harder drukt. Een
 * gewone lijn heeft overal dezelfde dikte, op het scherm en in een PDF. Daarom wordt zo'n streep
 * een gevulde vorm: de omtrek van de lijn, met overal zijn eigen dikte (zie `penOutline`).
 */

/** Halve druk geeft de gekozen dikte; licht drukken 30 % daarvan, zo hard mogelijk 170 %. */
export function widthFactor(pressure: number): number {
  return 0.3 + 1.4 * Math.min(Math.max(pressure, 0), 1);
}

/**
 * De druk, wat gladgestreken: een stylus meldt kleine sprongen, en die zou je als bobbels in de
 * lijn zien. Elke meting telt voor een deel mee; de eerste helemaal.
 */
export function smoothPressure(measured: number, previous?: number): number {
  return previous === undefined ? measured : previous + 0.4 * (measured - previous);
}

/** Of deze streep met druk is getekend (dan hebben alle punten een druk). */
export function hasPressure(points: readonly PenPoint[]): boolean {
  return points[0]?.pressure !== undefined;
}

/**
 * Een stylus die geen druk meet, meldt steeds hetzelfde getal. Dan is het een gewone streep, met de
 * dikte die je koos.
 */
export function withoutFlatPressure(points: readonly PenPoint[]): PenPoint[] {
  const [low, high] = extremes(points.map((point) => point.pressure ?? 0));
  if (high - low > 0.02) return [...points];
  return points.map(({ x, y }) => ({ x, y }));
}

/** De kleinste en grootste waarde (zonder duizenden argumenten aan `Math.max` te geven). */
function extremes(values: readonly number[]): [number, number] {
  let low = Infinity;
  let high = -Infinity;
  for (const value of values) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return [low, high];
}

/** De grootste dikte van een streep, met zijn druk meegerekend. */
export function widestWidth(points: readonly PenPoint[], strokeWidth: number): number {
  if (!hasPressure(points)) return strokeWidth;
  return strokeWidth * widthFactor(extremes(points.map((point) => point.pressure ?? 0))[1]);
}

/** Een gesloten vorm: vanaf `start` rechte lijnen (`to`) en kubische bochten, en terug. */
export type Shape = { start: Point; parts: ({ to: Point } | CurveSegment)[] };

/** Een plek op de lijn, met de halve dikte en de richting (lengte 1) daar. */
type Sample = Point & { half: number; dx: number; dy: number };

/** Hoe ver de omtrek van de echte bocht mag afwijken (in punten): niet te zien. */
const FLATNESS = 0.03;
/** Tot deze draai (de cosinus van 15 graden) loopt de strook langs de lijn gewoon door. */
const STRAIGHT_ON = 0.966;
/** En zolang de halve dikte per punt lengte niet meer dan zoveel verandert. */
const STEADY = 0.15;

function direction(from: Point, to: Point): { dx: number; dy: number } | null {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return length < 1e-6 ? null : { dx: (to.x - from.x) / length, dy: (to.y - from.y) / length };
}

/** Hoe ver `p` van het lijnstuk van `a` naar `b` ligt, met x, y en de halve dikte als maten. */
function offLine(p: number[], a: number[], b: number[]): number {
  const along = a.map((value, k) => b[k]! - value);
  const length = along.reduce((sum, d) => sum + d * d, 0);
  const dot = along.reduce((sum, d, k) => sum + d * (p[k]! - a[k]!), 0);
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, dot / length));
  return Math.hypot(...along.map((d, k) => p[k]! - a[k]! - t * d));
}

type Dot = Point & { half: number };

/**
 * Plekken langs de vloeiende lijn: dicht op elkaar in een bocht, ver uit elkaar op een recht stuk.
 * Sta je even stil, dan eindigt daar een stuk lijn en begint het volgende, met de druk en richting
 * van dat moment; wat je daar het hardst drukte, wordt een stip.
 */
function samplesOf(points: readonly PenPoint[], strokeWidth: number) {
  const half = (point: PenPoint) => (strokeWidth * widthFactor(point.pressure ?? 0.5)) / 2;
  const { start, segments } = penCurve(points);
  const lines: Sample[][] = [];
  let line: Sample[] | null = null;
  const dots: Dot[] = [];
  const pressedAt = (here: Dot) => {
    const dot = dots[dots.length - 1];
    if (dot && !direction(dot, here)) dot.half = Math.max(dot.half, here.half);
    else dots.push(here);
  };
  let from: PenPoint = start;
  for (const { c1, c2, to } of segments) {
    const ends = [from, c1, c2, to].map((point: PenPoint) => [point.x, point.y, half(point)]);
    const at = (t: number) => {
      const s = 1 - t;
      const weights = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
      const [x, y, h] = [0, 1, 2].map((k) =>
        ends.reduce((sum, end, i) => sum + end[k]! * weights[i]!, 0),
      );
      return { x: x!, y: y!, half: h! };
    };
    const along = direction(from, to);
    const first = direction(from, c1) ?? direction(from, c2) ?? along;
    const last = direction(c2, to) ?? direction(c1, to) ?? along;
    if (!first || !last) {
      for (let k = 0; k <= 8; k++) pressedAt(at(k / 8));
      line = null;
    } else {
      const bend = Math.max(
        offLine(ends[1]!, ends[0]!, ends[3]!),
        offLine(ends[2]!, ends[0]!, ends[3]!),
      );
      const steps = Math.max(1, Math.ceil(Math.sqrt(bend / FLATNESS)));
      if (!line) {
        line = [{ ...at(0), ...first }];
        lines.push(line);
      }
      for (let k = 1; k <= steps; k++) {
        const here = at(k / steps);
        // De richting op deze plek: die van een heel klein stukje lijn eromheen.
        const heading =
          k === steps ? last : (direction(at(k / steps - 1e-3), at(k / steps + 1e-3)) ?? last);
        const previous: Sample = line[line.length - 1]!;
        if (direction(previous, here)) line.push({ ...here, ...heading });
        else pressedAt(here);
      }
    }
    from = to;
  }
  return { lines, dots };
}

/** Een punt naast de lijn: `side` keer de halve dikte, haaks op de richting. */
const beside = ({ x, y, half }: Sample, { dx, dy }: { dx: number; dy: number }, side: 1 | -1) => ({
  x: x - side * dy * half,
  y: y + side * dx * half,
});

/** Een strook langs de plekken: aan de ene kant heen, aan de andere kant terug. */
function strip(samples: readonly Sample[]): Shape {
  const there = samples.map((sample) => beside(sample, sample, 1));
  const back = samples.map((sample) => beside(sample, sample, -1)).reverse();
  const [start, ...rest] = [...there, ...back];
  return { start: start!, parts: rest.map((to) => ({ to })) };
}

/**
 * Twee cirkels met alles ertussen, tot de rechte lijnen die beide cirkels raken. Ligt de ene cirkel
 * in de andere, dan is er niets tussen.
 */
function joined(a: Sample, b: Sample): Shape[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const tilt = (a.half - b.half) / length;
  if (Math.abs(tilt) >= 1) return [circle(a), circle(b)];
  const { dx, dy } = direction(a, b)!;
  const across = Math.sqrt(1 - tilt * tilt);
  const touch = ({ x, y, half }: Sample, side: 1 | -1) => ({
    x: x + half * (tilt * dx - side * across * dy),
    y: y + half * (tilt * dy + side * across * dx),
  });
  const parts = [touch(b, 1), touch(b, -1), touch(a, -1)].map((to) => ({ to }));
  return [circle(a), { start: touch(a, 1), parts }, circle(b)];
}

/** Een cirkel in vier bochten, in dezelfde draairichting als een strook (zie `penOutline`). */
function circle({ x, y, half: r }: Dot): Shape {
  const k = 0.5522847498 * r;
  const p = (px: number, py: number) => ({ x: x + px, y: y + py });
  return {
    start: p(r, 0),
    parts: [
      { c1: p(r, -k), c2: p(k, -r), to: p(0, -r) },
      { c1: p(-k, -r), c2: p(-r, -k), to: p(-r, 0) },
      { c1: p(-r, k), c2: p(-k, r), to: p(0, r) },
      { c1: p(k, r), c2: p(r, k), to: p(r, 0) },
    ],
  };
}

/**
 * De omtrek van een streep met wisselende dikte, als vormen die samen in één keer gevuld worden.
 * Langs de lijn loopt een strook; aan het begin en eind staat een cirkel (ronde uiteinden). In een
 * hoek en waar de dikte snel verandert, houdt de strook op: daar komen cirkels, met de rechte
 * raaklijnen ertussen (zie `joined`).
 *
 * Alle vormen draaien dezelfde kant op. Dan geeft vullen volgens "nonzero" (de standaard van SVG en
 * PDF) precies alles wat minstens één vorm bedekt, zonder gaten waar ze elkaar overlappen.
 */
export function penOutline(points: readonly PenPoint[], strokeWidth: number): Shape[] {
  const { lines, dots } = samplesOf(points, strokeWidth);
  return [...dots.map(circle), ...lines.flatMap(outlineOf)];
}

/** De omtrek van één stuk lijn zonder stilstaan. */
function outlineOf(samples: readonly Sample[]): Shape[] {
  const shapes = [circle(samples[0]!)];
  let run = [samples[0]!];
  const endRun = () => {
    if (run.length > 1) shapes.push(strip(run));
  };
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    const step = direction(a, b)!;
    // De richting en dikte blijven bijna gelijk: dan volgt de strook de lijn, en steekt de ronde pen
    // er niet buiten.
    const smooth =
      a.dx * step.dx + a.dy * step.dy > STRAIGHT_ON &&
      b.dx * step.dx + b.dy * step.dy > STRAIGHT_ON &&
      Math.abs(b.half - a.half) < STEADY * Math.hypot(b.x - a.x, b.y - a.y);
    if (smooth) {
      run.push(b);
      continue;
    }
    endRun();
    shapes.push(...joined(a, b));
    run = [b];
  }
  endRun();
  shapes.push(circle(samples[samples.length - 1]!));
  return shapes;
}

/** De vormen als één SVG-pad, met de punten omgerekend door `map` (bijvoorbeeld naar het scherm). */
export function outlinePath(shapes: readonly Shape[], map: (point: Point) => Point): string {
  const n = (value: number) => String(Math.round(value * 100) / 100);
  const p = (point: Point) => {
    const { x, y } = map(point);
    return `${n(x)} ${n(y)}`;
  };
  return shapes
    .map(
      ({ start, parts }) =>
        `M${p(start)}${parts
          .map((part) =>
            'c1' in part ? `C${p(part.c1)} ${p(part.c2)} ${p(part.to)}` : `L${p(part.to)}`,
          )
          .join('')}Z`,
    )
    .join('');
}
