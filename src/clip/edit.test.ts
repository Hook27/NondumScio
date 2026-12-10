import { describe, expect, it } from 'vitest';
import {
  addBox,
  boundsOf,
  boxAt,
  cutAt,
  cutOutStrip,
  edgeOf,
  handleAt,
  moveBox,
  normRect,
  resizeBox,
  swapBox,
} from './edit';
import type { Box, Cut } from './types';

const box = (id: number, x: number, y: number, w: number, h: number): Box => ({ id, x, y, w, h });
const SIZE = { W: 1000, H: 5000 };

describe('kaders', () => {
  it('een rechthoek uit twee hoeken, in elke richting', () => {
    expect(normRect({ x: 50, y: 80 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, w: 40, h: 60 });
  });

  it('een nieuw kader komt op zijn plaats van boven naar onder', () => {
    const boxes = [box(1, 0, 0, 10, 10), box(2, 0, 500, 10, 10)];
    expect(addBox(boxes, box(3, 0, 200, 10, 10))).toEqual({
      boxes: [boxes[0], box(3, 0, 200, 10, 10), boxes[1]],
      index: 1,
    });
    // Op dezelfde hoogte: van links naar rechts.
    expect(addBox(boxes, box(4, 5, 0, 10, 10)).index).toBe(1);
    expect(addBox(boxes, box(5, 0, 900, 10, 10)).index).toBe(2);
  });

  it('verplaatsen blijft binnen het beeld, en de knippen schuiven mee', () => {
    const boxes = [box(1, 100, 100, 200, 300), box(2, 0, 1000, 100, 100)];
    const cuts: Cut[] = [
      { id: 5, b: 1, sy: 250 },
      { id: 6, b: 2, sy: 1050 },
    ];
    const moved = moveBox(boxes, cuts, 1, 150, 4900, SIZE);
    expect(moved.boxes[0]).toEqual(box(1, 150, 4700, 200, 300));
    expect(moved.cuts).toEqual([
      { id: 5, b: 1, sy: 4850 },
      { id: 6, b: 2, sy: 1050 },
    ]);
    expect(boxes[0]!.y).toBe(100);
  });

  it('groter en kleiner maken aan een rand of hoek, minstens 8 px', () => {
    const o = box(1, 100, 100, 200, 300);
    expect(resizeBox(o, 'se', 50, 20, SIZE)).toEqual(box(1, 100, 100, 250, 320));
    expect(resizeBox(o, 'nw', -500, -10, SIZE)).toEqual(box(1, 0, 90, 300, 310));
    expect(resizeBox(o, 'e', -1000, 0, SIZE).w).toBe(8);
    expect(resizeBox(o, 'n', 0, 0, SIZE)).toEqual(o);
  });

  it('vindt randen en hoeken, de hoeken iets ruimer', () => {
    const b = box(1, 100, 100, 200, 200);
    expect(edgeOf(b, { x: 200, y: 102 }, 5)).toBe('n');
    expect(edgeOf(b, { x: 298, y: 200 }, 5)).toBe('e');
    expect(edgeOf(b, { x: 101, y: 299 }, 5)).toBe('sw');
    // Net buiten de rand maar binnen de ruimere hoekzone.
    expect(edgeOf(b, { x: 107, y: 100 }, 5)).toBe('nw');
    expect(edgeOf(b, { x: 200, y: 200 }, 5)).toBe('');
    expect(edgeOf(b, { x: 50, y: 50 }, 5)).toBe('');
  });

  it('het gekozen kader gaat voor bij een rand', () => {
    const a = box(1, 0, 0, 100, 100);
    const b = box(2, 100, 0, 100, 100);
    expect(handleAt([a, b], 1, { x: 100, y: 50 }, 4)?.b).toBe(a);
    expect(handleAt([a, b], 2, { x: 100, y: 50 }, 4)?.b).toBe(b);
    expect(handleAt([a, b], null, { x: 50, y: 50 }, 4)).toBeNull();
  });

  it('het bovenste kader op een punt', () => {
    const a = box(1, 0, 0, 100, 100);
    const b = box(2, 50, 50, 100, 100);
    expect(boxAt([a, b], { x: 60, y: 60 })).toBe(b);
    expect(boxAt([a, b], { x: 10, y: 10 })).toBe(a);
    expect(boxAt([a, b], { x: 500, y: 10 })).toBeNull();
  });

  it('wisselt de plakvolgorde', () => {
    const boxes = [box(1, 0, 0, 1, 1), box(2, 0, 0, 1, 1), box(3, 0, 0, 1, 1)];
    expect(swapBox(boxes, 1, -1).map((b) => b.id)).toEqual([2, 1, 3]);
    expect(swapBox(boxes, 2, 1).map((b) => b.id)).toEqual([1, 2, 3]);
  });

  it('de rechthoek om alle kaders', () => {
    expect(boundsOf([box(1, 10, 20, 30, 40), box(2, 100, 0, 10, 10)])).toEqual({
      x: 10,
      y: 0,
      w: 100,
      h: 60,
    });
    expect(boundsOf([])).toBeNull();
  });
});

describe('weglaten', () => {
  it('deelt een geraakt kader in tweeën', () => {
    const out = cutOutStrip([box(1, 0, 0, 500, 1000)], { x: 50, y: 300, w: 100, h: 200 }, 10);
    expect(out.hit).toBe(1);
    expect(out.boxes).toEqual([box(1, 0, 0, 500, 300), box(10, 0, 500, 500, 500)]);
    expect(out.nextId).toBe(11);
  });

  it('een strook aan de bovenkant: het onderste deel houdt de id', () => {
    const out = cutOutStrip([box(1, 0, 100, 500, 1000)], { x: 0, y: 50, w: 10, h: 100 }, 10);
    expect(out.boxes).toEqual([box(1, 0, 150, 500, 950)]);
  });

  it('stukjes kleiner dan 4 px vervallen', () => {
    const out = cutOutStrip([box(1, 0, 0, 500, 1000)], { x: 0, y: 2, w: 10, h: 996 }, 10);
    expect(out.boxes).toEqual([]);
  });

  it('niets geraakt', () => {
    const boxes = [box(1, 0, 0, 100, 100)];
    const out = cutOutStrip(boxes, { x: 200, y: 0, w: 10, h: 10 }, 10);
    expect(out.hit).toBe(0);
    expect(out.boxes).toEqual(boxes);
  });
});

describe('knippen aanwijzen', () => {
  it('vindt een knip vlak bij de lijn, ook op het label rechts', () => {
    const boxes = [box(1, 100, 0, 200, 1000)];
    const cuts: Cut[] = [{ id: 7, b: 1, sy: 500 }];
    expect(cutAt(boxes, cuts, { x: 200, y: 503 }, 5)?.id).toBe(7);
    expect(cutAt(boxes, cuts, { x: 310, y: 500 }, 5)?.id).toBe(7);
    expect(cutAt(boxes, cuts, { x: 200, y: 520 }, 5)).toBeNull();
  });
});
