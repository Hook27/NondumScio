import { describe, expect, it } from 'vitest';
import type { Point } from './geometry';
import { isStroke, isStrokeKind, keptOnPage, moved, tooSmall, type PenAnnotation } from './model';
import {
  clampPoint,
  penBounds,
  penCurve,
  penHandles,
  penPath,
  resizeStroke,
  simplify,
  type CurveSegment,
} from './pen';

const pen = (points: Point[]): PenAnnotation => ({
  id: 1,
  page: 0,
  kind: 'pen',
  points,
  color: '#d92d20',
  strokeWidth: 2,
});

/** Een punt op een kubische bocht, van `from` via de stuurpunten naar het eindpunt. */
function at(from: Point, { c1, c2, to }: CurveSegment, t: number): Point {
  const s = 1 - t;
  const mix = (a: number, b: number, c: number, d: number) =>
    s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
  return { x: mix(from.x, c1.x, c2.x, to.x), y: mix(from.y, c1.y, c2.y, to.y) };
}

describe('de vloeiende lijn van de pen', () => {
  it('loopt van het eerste naar het laatste punt, via de middens van de lijnstukken', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 20 },
      { x: 30, y: 20 },
      { x: 40, y: 0 },
    ];
    const { start, segments } = penCurve(points);
    expect(start).toEqual({ x: 0, y: 0 });
    expect(segments.map((segment) => segment.to)).toEqual([
      { x: 20, y: 20 },
      { x: 35, y: 10 },
      { x: 40, y: 0 },
    ]);
  });

  it('is in elk stuk precies de kwadratische bocht met het punt als stuurpunt', () => {
    // Van (0,0) met stuurpunt (60,90) naar het midden (75,60) van (60,90)–(90,30).
    const points = [
      { x: 0, y: 0 },
      { x: 60, y: 90 },
      { x: 90, y: 30 },
    ];
    const { start, segments } = penCurve(points);
    const q = points[1]!;
    const end = { x: 75, y: 60 };
    for (const t of [0.25, 0.5, 0.8]) {
      const s = 1 - t;
      const expected = {
        x: s * s * start.x + 2 * s * t * q.x + t * t * end.x,
        y: s * s * start.y + 2 * s * t * q.y + t * t * end.y,
      };
      const point = at(start, segments[0]!, t);
      expect(point.x).toBeCloseTo(expected.x, 9);
      expect(point.y).toBeCloseTo(expected.y, 9);
    }
  });

  it('heeft geen knik op de overgangen tussen de stukken', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 30 },
      { x: 40, y: 35 },
      { x: 60, y: 5 },
      { x: 90, y: 20 },
    ];
    const { segments } = penCurve(points);
    for (let i = 0; i < segments.length - 2; i++) {
      // De richting aan het eind van het ene stuk is die aan het begin van het volgende.
      const { c2, to } = segments[i]!;
      const { c1 } = segments[i + 1]!;
      const cross = (to.x - c2.x) * (c1.y - to.y) - (to.y - c2.y) * (c1.x - to.x);
      expect(cross).toBeCloseTo(0, 9);
      expect((to.x - c2.x) * (c1.x - to.x) + (to.y - c2.y) * (c1.y - to.y)).toBeGreaterThan(0);
    }
  });

  it('is bij twee punten een rechte lijn, en bij één punt een stip', () => {
    const line = penCurve([
      { x: 1, y: 2 },
      { x: 9, y: 4 },
    ]);
    expect(line.segments).toEqual([{ c1: { x: 1, y: 2 }, c2: { x: 9, y: 4 }, to: { x: 9, y: 4 } }]);
    const dot = penCurve([{ x: 5, y: 5 }]);
    expect(dot.segments).toEqual([{ c1: { x: 5, y: 5 }, c2: { x: 5, y: 5 }, to: { x: 5, y: 5 } }]);
  });

  it('schrijft de lijn als SVG-pad, omgerekend en op twee decimalen', () => {
    const path = penPath(
      [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 0 },
      ],
      ({ x, y }) => ({ x: x * 2 + 10, y: y / 3 }),
    );
    // Omgerekend: (10,0), (12,⅓), (14,0). Eerst de bocht naar het midden (13,⅙), dan recht door.
    expect(path).toBe('M10 0C11.33 0.22 12.33 0.28 13 0.17C13 0.17 14 0 14 0');
  });
});

describe('een streep vereenvoudigen', () => {
  it('laat punten weg die (bijna) op de lijn liggen, en houdt begin en eind', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 0.1 },
      { x: 20, y: -0.2 },
      { x: 30, y: 0 },
    ];
    expect(simplify(points)).toEqual([
      { x: 0, y: 0 },
      { x: 30, y: 0 },
    ]);
  });

  it('houdt de knikken, en de punten direct ernaast', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 3, y: 0.1 },
      { x: 6, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
      { x: 10.1, y: 8 },
      { x: 10.1, y: 12 },
      { x: 10, y: 16 },
      { x: 10, y: 20 },
    ];
    // De knik is (10, 0); (3, 0.1), (10.1, 8) en (10.1, 12) liggen bijna op een recht stuk.
    expect(simplify(points)).toEqual([
      { x: 0, y: 0 },
      { x: 6, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
      { x: 10, y: 20 },
    ]);
  });

  it('vindt elke knik van een zigzag, ook na de eerste', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
      { x: 30, y: 10 },
      { x: 40, y: 0 },
      { x: 50, y: 10 },
    ];
    expect(simplify(points)).toEqual(points);
  });

  it('meet tot het lijnstuk, niet tot de hele lijn erdoor', () => {
    // Het middelste punt ligt op het verlengde van begin–eind, maar ver voorbij het eind.
    const points = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 10, y: 0 },
    ];
    expect(simplify(points)).toEqual(points);
  });

  it('gebruikt een grens van een tiende millimeter', () => {
    const just = (y: number) => [
      { x: 0, y: 0 },
      { x: 10, y },
      { x: 20, y: 0 },
    ];
    expect(simplify(just(0.29))).toHaveLength(2);
    // Precies op de grens valt hij nog weg.
    expect(simplify(just(0.3))).toHaveLength(2);
    expect(simplify(just(0.31))).toHaveLength(3);
  });

  /** Plekken op de vloeiende lijn, dicht op elkaar. */
  function sample(points: Point[]): Point[] {
    const { start, segments } = penCurve(points);
    const result = [start];
    let from = start;
    for (const segment of segments) {
      for (let t = 0.05; t <= 1.0001; t += 0.05) result.push(at(from, segment, t));
      from = segment.to;
    }
    return result;
  }
  /** Hoe ver de ene lijn op zijn verst van de andere ligt (beide als dichte rij plekken). */
  function farthest(a: Point[], b: Point[]): number {
    const near = (p: Point) => {
      let best = Infinity;
      for (let i = 0; i < b.length - 1; i++) {
        const u = b[i]!;
        const v = b[i + 1]!;
        const dx = v.x - u.x;
        const dy = v.y - u.y;
        const length = dx * dx + dy * dy;
        const t =
          length === 0
            ? 0
            : Math.max(0, Math.min(1, ((p.x - u.x) * dx + (p.y - u.y) * dy) / length));
        best = Math.min(best, Math.hypot(p.x - u.x - t * dx, p.y - u.y - t * dy));
      }
      return best;
    };
    return Math.max(...a.map(near));
  }
  /** Een streep zoals een hand hem tekent: een punt per 2 punten langs de hoekpunten. */
  function drawn(corners: Point[]): Point[] {
    const result = [corners[0]!];
    for (let i = 1; i < corners.length; i++) {
      const a = corners[i - 1]!;
      const b = corners[i]!;
      const steps = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 2));
      for (let k = 1; k <= steps; k++) {
        result.push({ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps });
      }
    }
    return result;
  }

  it('na het loslaten ligt de lijn (bijna) waar je hem tekende, ook bij een scherpe hoek', () => {
    const shapes = {
      hoek: drawn([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ]),
      vinkje: drawn([
        { x: 0, y: 50 },
        { x: 30, y: 80 },
        { x: 100, y: 0 },
      ]),
      handschrift: Array.from({ length: 300 }, (_, i) => ({
        x: i * 1.5 + 8 * Math.sin(i / 4),
        y: 20 * Math.sin(i / 9) + 6 * Math.cos(i / 2.5),
      })),
    };
    for (const [name, points] of Object.entries(shapes)) {
      const before = sample(points);
      const fewer = simplify(points);
      expect(fewer.length, name).toBeLessThan(points.length);
      const after = sample(fewer);
      // Een halve punt: minder dan twee tiende millimeter, niet te zien.
      expect(farthest(after, before), name).toBeLessThan(0.5);
      expect(farthest(before, after), name).toBeLessThan(0.5);
    }
  });

  it('kan een heel lange streep aan', () => {
    const points = Array.from({ length: 50_000 }, (_, i) => ({ x: i, y: Math.sin(i / 50) * 40 }));
    const fewer = simplify(points);
    expect(fewer.length).toBeLessThan(points.length / 3);
    expect(fewer[0]).toEqual(points[0]);
    expect(fewer.at(-1)).toEqual(points.at(-1));
  });
});

describe('een streep als annotatie', () => {
  const page = { width: 600, height: 800 };

  it('kent zijn omvang', () => {
    expect(
      penBounds([
        { x: 30, y: 50 },
        { x: 10, y: 80 },
        { x: 20, y: 60 },
      ]),
    ).toEqual({ x: 10, y: 50, width: 20, height: 30 });
    expect(penBounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('houdt een punt binnen de pagina', () => {
    expect(clampPoint({ x: -5, y: 900 }, page)).toEqual({ x: 0, y: 800 });
    expect(clampPoint({ x: 700, y: -1 }, page)).toEqual({ x: 600, y: 0 });
    expect(clampPoint({ x: 12, y: 34 }, page)).toEqual({ x: 12, y: 34 });
  });

  it('verschuift met alle punten tegelijk', () => {
    expect(
      moved(
        pen([
          { x: 1, y: 2 },
          { x: 3, y: 4 },
        ]),
        10,
        -1,
      ),
    ).toMatchObject({
      points: [
        { x: 11, y: 1 },
        { x: 13, y: 3 },
      ],
    });
  });

  it('is te klein als hij nauwelijks van zijn plek kwam (een klik)', () => {
    expect(tooSmall(pen([{ x: 5, y: 5 }]))).toBe(true);
    expect(
      tooSmall(
        pen([
          { x: 5, y: 5 },
          { x: 7, y: 8 },
        ]),
      ),
    ).toBe(true);
    // Een korte schuine streep: in geen van beide richtingen 4 punten, samen wel.
    expect(
      tooSmall(
        pen([
          { x: 5, y: 5 },
          { x: 8, y: 8 },
        ]),
      ),
    ).toBe(false);
  });

  it('blijft bij verschuiven binnen de pagina, en houdt zijn vorm', () => {
    const shape = pen([
      { x: 590, y: 10 },
      { x: 620, y: -10 },
      { x: 640, y: 20 },
    ]);
    expect(keptOnPage(shape, page)).toMatchObject({
      points: [
        { x: 550, y: 20 },
        { x: 580, y: 0 },
        { x: 600, y: 30 },
      ],
    });
  });
});

describe('een streep vergroten met de greepjes', () => {
  const base = { width: 600, height: 800 };
  /** Een streep van (100, 100) tot (200, 180): 100 breed en 80 hoog. */
  const stroke = [
    { x: 100, y: 100 },
    { x: 150, y: 180 },
    { x: 200, y: 120 },
  ];
  const round = (points: Point[]) =>
    points.map(({ x, y }) => ({ x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }));

  it('een zijgreepje rekt in één richting; de overkant blijft staan', () => {
    // Rechts 50 verder: 150 breed, links blijft op 100.
    expect(round(resizeStroke(stroke, 'e', { x: 50, y: 30 }, base, 0))).toEqual([
      { x: 100, y: 100 },
      { x: 175, y: 180 },
      { x: 250, y: 120 },
    ]);
    // Boven 40 hoger: 120 hoog, onder blijft op 180.
    expect(round(resizeStroke(stroke, 'n', { x: 20, y: -40 }, base, 0))).toEqual([
      { x: 100, y: 60 },
      { x: 150, y: 180 },
      { x: 200, y: 90 },
    ]);
    // Links 20 naar rechts: 80 breed, rechts blijft op 200.
    expect(round(resizeStroke(stroke, 'w', { x: 20, y: 0 }, base, 0))).toEqual([
      { x: 120, y: 100 },
      { x: 160, y: 180 },
      { x: 200, y: 120 },
    ]);
  });

  it('een hoekgreepje houdt de verhouding: de richting die het meest verandert, telt', () => {
    // Breedte ×1,5 (50 op 100), hoogte ×1,125 (10 op 80): alles ×1,5 vanaf linksboven.
    const bigger = penBounds(resizeStroke(stroke, 'se', { x: 50, y: 10 }, base, 0));
    expect(bigger).toEqual({ x: 100, y: 100, width: 150, height: 120 });
    // Kleiner: hoogte ×0,5 (−40 op 80) verandert meer dan breedte ×0,9: alles ×0,5.
    const smaller = penBounds(resizeStroke(stroke, 'se', { x: -10, y: -40 }, base, 0));
    expect(smaller).toEqual({ x: 100, y: 100, width: 50, height: 40 });
    // Linksboven: de hoek rechtsonder blijft staan.
    const nw = penBounds(resizeStroke(stroke, 'nw', { x: -100, y: 0 }, base, 0));
    expect(nw).toEqual({ x: 0, y: 20, width: 200, height: 160 });
  });

  it('voorbij de overkant gesleept, spiegelt de streep in die richting', () => {
    // Rechts 300 naar links: van 100 breed naar −200, gespiegeld om de linkerkant (x = 100).
    const mirrored = resizeStroke(stroke, 'e', { x: -300, y: 0 }, base, 0);
    expect(round(mirrored)).toEqual([
      { x: 100, y: 100 },
      { x: 0, y: 180 },
      { x: -100, y: 120 },
    ]);
    // Een hoek: alleen de richting die voorbij ging, spiegelt; de maat is die van de verandering.
    const corner = resizeStroke(stroke, 'se', { x: -150, y: 0 }, base, 0);
    expect(round(corner)).toEqual([
      { x: 100, y: 100 },
      { x: 75, y: 140 },
      { x: 50, y: 110 },
    ]);
  });

  it('op een gedraaide pagina volgt het greepje wat je ziet', () => {
    // Een kwartslag rechtsom: (x, y) staat op het scherm op (800 − y, x). Het greepje rechts (e)
    // schuift op het scherm naar rechts; in de basisstand is dat de bovenkant (kleinere y).
    const shown = (points: Point[]) =>
      penBounds(points.map(({ x, y }) => ({ x: base.height - y, y: x })));
    const before = shown(stroke);
    const after = shown(resizeStroke(stroke, 'e', { x: 40, y: 0 }, base, 90));
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.width).toBeCloseTo(before.width + 40, 9);
    expect(after.height).toBeCloseTo(before.height, 9);
    expect(penBounds(resizeStroke(stroke, 'e', { x: 40, y: 0 }, base, 90))).toMatchObject({
      x: 100,
      y: 60,
      width: 100,
      height: 120,
    });
  });

  it('een rechte streep heeft geen zijgreepjes in de richting waarin hij recht is', () => {
    const flat = [
      { x: 100, y: 200 },
      { x: 160, y: 201 },
      { x: 300, y: 199.5 },
    ];
    expect(penHandles(stroke, base, 0)).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
    expect(penHandles(flat, base, 0)).toEqual(['nw', 'ne', 'e', 'se', 'sw', 'w']);
    // Gedraaid staat dezelfde streep rechtop: dan vallen links en rechts weg.
    expect(penHandles(flat, base, 90)).toEqual(['nw', 'n', 'ne', 'se', 's', 'sw']);
  });

  it('een hoekgreepje van een rechte streep volgt alleen de lengte', () => {
    const flat = [
      { x: 100, y: 200 },
      { x: 200, y: 202 },
    ];
    // Ook al gaat de muis 60 omlaag: alleen de lengte telt (×1,5), het hoogteverschil groeit mee.
    expect(round(resizeStroke(flat, 'se', { x: 50, y: 60 }, base, 0))).toEqual([
      { x: 100, y: 200 },
      { x: 250, y: 203 },
    ]);
  });
});

describe('de markeerstift is ook een streep', () => {
  const page = { width: 600, height: 800 };
  const marker = (points: Point[]): PenAnnotation => ({ ...pen(points), kind: 'marker' });

  it('pen en markeerstift zijn uit de vrije hand, de rest niet', () => {
    expect(isStroke(marker([]))).toBe(true);
    expect(isStroke(pen([]))).toBe(true);
    for (const kind of ['select', 'text', 'highlight', 'rect', 'line', 'redact'] as const) {
      expect(isStrokeKind(kind), kind).toBe(false);
    }
  });

  it('verschuift, blijft op de pagina en kent een klik, net als de pen', () => {
    const shape = marker([
      { x: 590, y: 10 },
      { x: 640, y: 20 },
    ]);
    expect(moved(shape, 5, 6)).toMatchObject({
      kind: 'marker',
      points: [
        { x: 595, y: 16 },
        { x: 645, y: 26 },
      ],
    });
    expect(keptOnPage(shape, page)).toMatchObject({
      kind: 'marker',
      points: [
        { x: 550, y: 10 },
        { x: 600, y: 20 },
      ],
    });
    expect(tooSmall(shape)).toBe(false);
    expect(tooSmall(marker([{ x: 5, y: 5 }]))).toBe(true);
  });
});
