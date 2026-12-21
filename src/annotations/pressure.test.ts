import { describe, expect, it } from 'vitest';
import type { Point } from './geometry';
import { moved, type PenAnnotation } from './model';
import { penCurve, resizeStroke, simplify, type PenPoint } from './pen';
import {
  hasPressure,
  outlinePath,
  penOutline,
  smoothPressure,
  widestWidth,
  widthFactor,
  withoutFlatPressure,
  type Shape,
} from './pressure';

/** Een punt op een kubische bocht. */
function cubic(a: number, b: number, c: number, d: number, t: number) {
  const s = 1 - t;
  return s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
}

/** Een vorm als veelhoek (bochten in 16 stukjes). */
function polygon({ start, parts }: Shape): Point[] {
  const result = [start];
  let from = start;
  for (const part of parts) {
    if ('c1' in part) {
      for (let k = 1; k <= 16; k++) {
        const t = k / 16;
        result.push({
          x: cubic(from.x, part.c1.x, part.c2.x, part.to.x, t),
          y: cubic(from.y, part.c1.y, part.c2.y, part.to.y, t),
        });
      }
    } else result.push(part.to);
    from = part.to;
  }
  return result;
}

const area = (points: Point[]) =>
  points.reduce((sum, a, i) => {
    const b = points[(i + 1) % points.length]!;
    return sum + (a.x * b.y - b.x * a.y) / 2;
  }, 0);

/** Hoe vaak de omtrek om een punt heen draait: gevuld als het geen 0 is ("nonzero"). */
function winding(polygons: Point[][], { x, y }: Point): number {
  let turns = 0;
  for (const points of polygons) {
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!;
      const b = points[(i + 1) % points.length]!;
      if (a.y <= y === b.y <= y) continue;
      if (a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x) > x) turns += b.y > a.y ? 1 : -1;
    }
  }
  return turns;
}

/**
 * Hoe het hoort: overal langs de lijn een ronde pen met de dikte van die plek. Geeft per punt hoe
 * ver het buiten (positief) of binnen (negatief) dat gebied ligt.
 */
function truth(points: PenPoint[], strokeWidth: number) {
  const { start, segments } = penCurve(points);
  const spots: { x: number; y: number; half: number }[] = [];
  let from = start;
  for (const { c1, c2, to } of segments) {
    for (let k = 0; k <= 60; k++) {
      const at = (key: 'x' | 'y' | 'pressure') =>
        cubic(from[key]!, c1[key]!, c2[key]!, to[key]!, k / 60);
      spots.push({ x: at('x'), y: at('y'), half: (strokeWidth * widthFactor(at('pressure'))) / 2 });
    }
    from = to;
  }
  return ({ x, y }: Point) => {
    let best = Infinity;
    for (const spot of spots) best = Math.min(best, Math.hypot(x - spot.x, y - spot.y) - spot.half);
    return best;
  };
}

const wave = (n: number, make: (i: number) => [number, number, number]): PenPoint[] =>
  Array.from({ length: n }, (_, i) => {
    const [x, y, pressure] = make(i);
    return { x, y, pressure };
  });

/** Strepen die het moeilijk maken, met de dikte van de pen. */
const STROKES: Record<string, [PenPoint[], number]> = {
  'recht, van licht naar hard': [wave(12, (i) => [i * 5, 10, i / 11]), 6],
  'handschrift met krappe lussen': [
    wave(70, (i) => [
      i * 0.8 + 6 * Math.sin(i / 3),
      14 + 8 * Math.cos(i / 3),
      0.5 + 0.5 * Math.sin(i / 7),
    ]),
    4,
  ],
  'bocht krapper dan de pen dik is': [
    wave(24, (i) => [20 + 2 * Math.cos(i / 4), 20 + 2 * Math.sin(i / 4), 0.9]),
    6,
  ],
  'scherpe hoeken heen en weer': [
    wave(9, (i) => [5 + i * 5, i % 2 ? 40 : 5, i % 3 ? 0.9 : 0.1]),
    6,
  ],
  'recht terug over zichzelf': [
    [
      { x: 5, y: 10, pressure: 0.2 },
      { x: 45, y: 10, pressure: 1 },
      { x: 15, y: 10, pressure: 0.6 },
      { x: 30, y: 10.5, pressure: 0.1 },
    ],
    6,
  ],
  'stilstaan in een scherpe hoek': [
    [
      { x: 5, y: 8, pressure: 0.5 },
      { x: 40, y: 12, pressure: 0.6 },
      { x: 40, y: 12, pressure: 0.6 },
      { x: 8, y: 20, pressure: 0.5 },
    ],
    3,
  ],
  'stilstaan in een haakse bocht': [
    [
      { x: 5, y: 10, pressure: 0.8 },
      { x: 40, y: 10, pressure: 0.8 },
      { x: 40, y: 10, pressure: 0.8 },
      { x: 45, y: 45, pressure: 0.8 },
    ],
    6,
  ],
  'na stilstaan harder verder': [
    [
      { x: 5, y: 20, pressure: 0 },
      { x: 25, y: 20, pressure: 0 },
      { x: 25, y: 20, pressure: 1 },
      { x: 25, y: 20, pressure: 1 },
      { x: 55, y: 20, pressure: 1 },
    ],
    6,
  ],
  'snel van dun naar dik': [
    [
      { x: 10, y: 20, pressure: 0 },
      { x: 16, y: 20, pressure: 1 },
      { x: 50, y: 20, pressure: 1 },
    ],
    6,
  ],
  'een korte haal, van dun naar dik': [
    [
      { x: 10, y: 20, pressure: 0 },
      { x: 20, y: 20, pressure: 1 },
    ],
    6,
  ],
  'ineens bijna loslaten': [
    [
      { x: 5, y: 20, pressure: 1 },
      { x: 39.8, y: 20, pressure: 1 },
      { x: 40, y: 20, pressure: 1 },
      { x: 40.2, y: 20, pressure: 0 },
      { x: 40.4, y: 20, pressure: 0 },
      { x: 55, y: 20, pressure: 0 },
    ],
    6,
  ],
  'kort boogje, krapper dan de pen dik is': [
    wave(5, (i) => [20 + 2 * Math.cos(i / 3), 20 + 2 * Math.sin(i / 3), 0.9]),
    6,
  ],
  'harder drukken zonder te bewegen': [
    [
      { x: 10, y: 20, pressure: 0.1 },
      { x: 10, y: 20, pressure: 0.4 },
      { x: 10, y: 20, pressure: 1 },
      { x: 10, y: 20, pressure: 0.2 },
      { x: 45, y: 25, pressure: 0.2 },
    ],
    6,
  ],
  'kruist zichzelf': [
    wave(40, (i) => [25 + 20 * Math.sin(i / 6), 20 + 14 * Math.sin(i / 3), 0.3 + (i % 10) / 15]),
    3,
  ],
};

describe('van druk naar dikte', () => {
  it('halve druk is de gekozen dikte, licht 30 % en hard 170 %', () => {
    expect(widthFactor(0.5)).toBeCloseTo(1, 9);
    expect(widthFactor(0)).toBeCloseTo(0.3, 9);
    expect(widthFactor(1)).toBeCloseTo(1.7, 9);
    // Een stylus die iets raars meldt, geeft geen rare dikte.
    expect(widthFactor(3)).toBeCloseTo(1.7, 9);
    expect(widthFactor(-1)).toBeCloseTo(0.3, 9);
  });

  it('strijkt sprongen glad; de eerste meting telt helemaal', () => {
    expect(smoothPressure(0.7)).toBe(0.7);
    expect(smoothPressure(1, 0.5)).toBeCloseTo(0.7, 9);
    expect(smoothPressure(0, 0.5)).toBeCloseTo(0.3, 9);
  });

  it('een stylus zonder drukmeting geeft een gewone streep', () => {
    const flat = wave(5, (i) => [i, i, 0.5 + (i % 2) * 0.01]);
    expect(withoutFlatPressure(flat)).toEqual(flat.map(({ x, y }) => ({ x, y })));
    expect(hasPressure(withoutFlatPressure(flat))).toBe(false);
    const real = wave(5, (i) => [i, i, i / 10]);
    expect(withoutFlatPressure(real)).toEqual(real);
    expect(withoutFlatPressure([{ x: 1, y: 2 }])).toEqual([{ x: 1, y: 2 }]);
  });

  it('kent de grootste dikte, voor het kader', () => {
    expect(
      widestWidth(
        wave(3, (i) => [i, 0, [0.2, 1, 0.4][i]!]),
        4,
      ),
    ).toBeCloseTo(6.8, 9);
    expect(widestWidth([{ x: 0, y: 0 }], 4)).toBe(4);
  });
});

describe('de vorm van een streep met wisselende dikte', () => {
  for (const [name, [points, strokeWidth]] of Object.entries(STROKES)) {
    it(`${name}: geen gaten en geen uitstulpingen`, () => {
      const polygons = penOutline(points, strokeWidth).map(polygon);
      const outside = truth(points, strokeWidth);
      let inside = 0;
      const wrong: string[] = [];
      for (let x = -8; x <= 66; x += 0.7) {
        for (let y = -8; y <= 54; y += 0.7) {
          const distance = outside({ x, y });
          const filled = winding(polygons, { x, y }) !== 0;
          if (filled) inside += 1;
          // Op de rand zelf mag het een fractie schelen.
          if (Math.abs(distance) < 0.12) continue;
          if (filled !== distance < 0)
            wrong.push(`${x.toFixed(1)},${y.toFixed(1)}: ${distance.toFixed(2)}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(inside).toBeGreaterThan(60);
    });
  }

  it('ook bij willekeurig gekrabbel met stilstaan en omkeren', () => {
    // Steeds dezelfde "willekeurige" getallen, zodat een fout altijd terug te vinden is.
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const wrong: string[] = [];
    for (let run = 0; run < 60; run++) {
      let [x, y] = [30, 24];
      const points: PenPoint[] = [];
      for (let i = 0; i < 9; i++) {
        points.push({ x, y, pressure: random() });
        // Een kwart van de keren stilstaan, anders een kleine of grote stap.
        if (random() < 0.25) continue;
        const reach = random() < 0.5 ? 3 : 22;
        x = Math.min(56, Math.max(4, x + (random() - 0.5) * 2 * reach));
        y = Math.min(44, Math.max(4, y + (random() - 0.5) * 2 * reach));
      }
      const strokeWidth = [1, 2, 4, 6][run % 4]!;
      const polygons = penOutline(points, strokeWidth).map(polygon);
      const outside = truth(points, strokeWidth);
      for (let i = 0; i < 1500; i++) {
        const spot = { x: random() * 60, y: random() * 48 };
        const distance = outside(spot);
        // Een vijfde punt is minder dan een tiende millimeter.
        if (Math.abs(distance) < 0.2 || distance > 3) continue;
        if ((winding(polygons, spot) !== 0) !== distance < 0) {
          wrong.push(`streep ${run}: ${distance.toFixed(2)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('alle vormen draaien dezelfde kant op, zodat overlap geen gat geeft', () => {
    for (const [name, [points, strokeWidth]] of Object.entries(STROKES)) {
      for (const shape of penOutline(points, strokeWidth)) {
        expect(area(polygon(shape)), name).toBeLessThan(0);
      }
    }
  });

  it('is op een recht stuk zuinig: twee uiteinden en één strook', () => {
    const shapes = penOutline(
      [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 100, y: 0, pressure: 0.5 },
      ],
      4,
    );
    expect(shapes.map((shape) => shape.parts.length)).toEqual([4, 3, 4]);
    expect(shapes[1]).toEqual({
      start: { x: 0, y: 2 },
      parts: [{ to: { x: 100, y: 2 } }, { to: { x: 100, y: -2 } }, { to: { x: 0, y: -2 } }],
    });
  });

  it('is op één plek een stip', () => {
    const dot = penOutline([{ x: 5, y: 5, pressure: 1 }], 4);
    expect(dot).toHaveLength(1);
    expect(area(polygon(dot[0]!))).toBeCloseTo(-Math.PI * 3.4 ** 2, 0);
  });

  it('wordt één SVG-pad van gesloten vormen, omgerekend naar het scherm', () => {
    const shape: Shape = {
      start: { x: 1, y: 2 },
      parts: [
        { to: { x: 3, y: 4 } },
        { c1: { x: 1, y: 1 }, c2: { x: 2, y: 2 }, to: { x: 1 / 3, y: 0 } },
      ],
    };
    const path = outlinePath([shape, { start: { x: 0, y: 0 }, parts: [] }], ({ x, y }) => ({
      x: x * 2,
      y: y + 1,
    }));
    expect(path).toBe('M2 3L6 5C2 2 4 3 0.67 1ZM0 1Z');
  });
});

describe('de druk blijft bij de streep', () => {
  const stroke = wave(4, (i) => [i * 40, (i % 2) * 50, i / 4]);
  const pressures = (points: PenPoint[]) => points.map((point) => point.pressure);

  it('bij verschuiven en vergroten', () => {
    const annotation: PenAnnotation = {
      id: 1,
      page: 0,
      kind: 'pen',
      points: stroke,
      color: '#d92d20',
      strokeWidth: 2,
    };
    const shifted = moved(annotation, 5, 5) as PenAnnotation;
    expect(shifted.points[1]).toEqual({ x: 45, y: 55, pressure: 0.25 });
    const base = { width: 600, height: 800 };
    const larger = resizeStroke(stroke, 'se', { x: 60, y: 0 }, base, 0);
    expect(larger[3]).toEqual({ x: 180, y: 75, pressure: 0.75 });
    expect(pressures(larger)).toEqual(pressures(stroke));
  });

  it('bij het weglaten van punten: waar de dikte verandert, blijft een punt staan', () => {
    const line = (pressure: (i: number) => number) => wave(21, (i) => [i * 5, 0, pressure(i)]);
    // Gelijkmatig dikker: begin en eind zeggen genoeg.
    expect(simplify(line((i) => i / 20))).toHaveLength(2);
    // Halverwege een keer hard gedrukt: dat punt en zijn buren blijven.
    const pressed = simplify(line((i) => (i === 10 ? 0.9 : 0.4)));
    expect(pressed.find((point) => point.x === 50)?.pressure).toBe(0.9);
    // Een verschil dat je niet ziet, telt niet.
    expect(simplify(line((i) => (i === 10 ? 0.45 : 0.4)))).toHaveLength(2);
  });
});
