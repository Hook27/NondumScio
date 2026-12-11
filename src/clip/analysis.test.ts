import { describe, expect, it } from 'vitest';
import {
  autoCuts,
  columnCount,
  columnsOf,
  fromStrip,
  keepValidCuts,
  lineHeight,
  makeLayout,
  makeStrip,
  piecesOf,
  RowProfiles,
  sizeProblem,
  snapStrip,
  snapSourceY,
  sortedCuts,
  toStrip,
} from './analysis';
import { fakeImage, lines } from './testImage';
import type { Box, ClipOptions, Cut } from './types';

const OPTIONS: ClipOptions = {
  ratio: 1.4142,
  colsAuto: true,
  cols: 3,
  mode: 'one',
  perImg: 3,
  gapCol: 40,
  margin: 32,
  gapBox: 16,
  snap: true,
  trimTop: true,
  autoTrim: true,
  exactRatio: false,
  caption: false,
  captionFileName: false,
  ocr: false,
  format: 'png',
  quality: 90,
  scale: 1,
};

const box = (id: number, x: number, y: number, w: number, h: number): Box => ({ id, x, y, w, h });

describe('witregels zoeken', () => {
  it('telt tekst als inhoud en wit als leeg', () => {
    const img = fakeImage(200, { text: [[20, 40]] });
    const p = new RowProfiles(img.read, 100).profile(box(1, 0, 0, 200, 100));
    expect(p[10]).toBe(0);
    expect(p[30]).toBeGreaterThan(50);
    expect(p[50]).toBe(0);
  });

  it('een effen gekleurde band is ook een witregel', () => {
    const img = fakeImage(200, { bands: [[40, 60]] });
    const p = new RowProfiles(img.read, 100).profile(box(1, 0, 0, 200, 100));
    expect(p[50]).toBe(0);
  });

  it('een rand in een andere kleur maakt een lege rij niet vol (de andere rand telt)', () => {
    const img = fakeImage(200, { text: [[20, 40]], darkLeft: true });
    const p = new RowProfiles(img.read, 100).profile(box(1, 0, 0, 200, 100));
    expect(p[10]).toBeLessThanOrEqual(4);
    expect(p[30]).toBeGreaterThan(50);
  });

  it('meet alleen rijen die nog niet bekend zijn', () => {
    const img = fakeImage(200, { text: lines(0, 1000) });
    const profiles = new RowProfiles(img.read, 1000);
    profiles.profile(box(1, 0, 100, 200, 300));
    expect(img.rowsRead()).toBe(300);
    // Onderrand 100 px omlaag: alleen het nieuwe stuk.
    profiles.profile(box(1, 0, 100, 200, 400));
    expect(img.rowsRead()).toBe(400);
    // Een andere breedte is een andere reep: opnieuw meten.
    profiles.profile(box(1, 10, 100, 150, 100));
    expect(img.rowsRead()).toBe(500);
  });

  it('leest grote stukken in brokken van hooguit 4 miljoen pixels', () => {
    const img = fakeImage(2000, {});
    new RowProfiles(img.read, 5000).profile(box(1, 0, 0, 2000, 5000));
    // 4e6 / 2000 = 2000 rijen per brok → 3 keer lezen.
    expect(img.reads()).toBe(3);
  });
});

describe('de strook', () => {
  const img = fakeImage(300, { text: lines(0, 1000) });
  const profiles = new RowProfiles(img.read, 1000);
  const boxes = [box(1, 50, 0, 200, 300), box(2, 0, 500, 300, 200)];

  it('zet de kaders onder elkaar met ruimte ertussen', () => {
    const strip = makeStrip(boxes, 16, profiles)!;
    expect(strip.H).toBe(300 + 16 + 200);
    expect(strip.W).toBe(300);
    expect(strip.minX).toBe(0);
    expect(strip.seams).toEqual([316]);
    expect(strip.segs.map((s) => [s.s0, s.s1])).toEqual([
      [0, 300],
      [316, 516],
    ]);
    // De ruimte tussen de kaders is leeg.
    expect(strip.blank[305]).toBe(1);
  });

  it('zonder kaders geen strook', () => {
    expect(makeStrip([], 16, profiles)).toBeNull();
  });

  it('rekent heen en terug tussen bron en strook', () => {
    const strip = makeStrip(boxes, 16, profiles)!;
    const cut: Cut = { id: 9, b: 2, sy: 550 };
    const p = toStrip(strip, cut)!;
    expect(p).toBe(316 + 50);
    expect(fromStrip(strip, p)).toEqual({ b: boxes[1], sy: 550 });
    // In de ruimte tussen twee kaders: het begin van het volgende kader.
    expect(fromStrip(strip, 305)).toEqual({ b: boxes[1], sy: 500 });
    expect(toStrip(strip, { id: 1, b: 99, sy: 0 })).toBeNull();
  });

  it('sorteert knippen op kader en dan op hoogte', () => {
    const cuts: Cut[] = [
      { id: 1, b: 2, sy: 520 },
      { id: 2, b: 1, sy: 200 },
      { id: 3, b: 1, sy: 100 },
      { id: 4, b: 7, sy: 1 },
    ];
    expect(sortedCuts(boxes, cuts).map((c) => c.id)).toEqual([3, 2, 1]);
  });
});

describe('knippen plaatsen', () => {
  it('kiest een witregel in de buurt, nooit midden in een tekstregel', () => {
    // Regels van 20 px met 10 px wit: 0-20, 30-50, 60-80, …
    const img = fakeImage(300, { text: lines(0, 600) });
    const strip = makeStrip([box(1, 0, 0, 300, 600)], 16, new RowProfiles(img.read, 600))!;
    for (const t of [35, 100, 233, 410]) {
      const p = snapStrip(strip, t, 40);
      expect(strip.blank[p]).toBe(1);
    }
  });

  it('heeft een voorkeur voor een brede witruimte', () => {
    const img = fakeImage(300, { text: [...lines(0, 290), ...lines(350, 600)] });
    const strip = makeStrip([box(1, 0, 0, 300, 600)], 16, new RowProfiles(img.read, 600))!;
    const p = snapStrip(strip, 300, 80);
    expect(p).toBeGreaterThanOrEqual(290);
    expect(p).toBeLessThan(350);
  });

  it('heeft een voorkeur voor de naad tussen twee kaders', () => {
    const img = fakeImage(300, { text: lines(0, 1000) });
    const boxes = [box(1, 0, 0, 300, 300), box(2, 0, 400, 300, 300)];
    const strip = makeStrip(boxes, 16, new RowProfiles(img.read, 1000))!;
    expect(snapStrip(strip, 300, 60)).toBe(316);
  });

  it('zonder witregel in de buurt blijft het doel', () => {
    const img = fakeImage(300, { text: [[0, 600]] });
    const strip = makeStrip([box(1, 0, 0, 300, 600)], 16, new RowProfiles(img.read, 600))!;
    expect(snapStrip(strip, 300.4, 50)).toBe(300);
  });

  it('een knip die je zelf zet, landt op een witregel in hetzelfde kader', () => {
    const img = fakeImage(300, { text: lines(0, 600) });
    const b = box(1, 0, 100, 300, 400);
    const strip = makeStrip([b], 16, new RowProfiles(img.read, 600))!;
    const s = snapSourceY(strip, b, 245, 20);
    expect(s.b).toBe(b);
    // Bronrijen 240-260 zijn tekst (8e regel); de knip moet ervoor of erna.
    expect(s.sy < 240 || s.sy >= 260).toBe(true);
  });
});

describe('aantal kolommen', () => {
  const tall = (H: number) => {
    const img = fakeImage(400, {});
    return makeStrip([box(1, 0, 0, 400, H)], 16, new RowProfiles(img.read, H))!;
  };

  it('A4 liggend: lange strook → meerdere kolommen naast elkaar', () => {
    const n = columnCount(tall(6000), OPTIONS);
    // 400 px breed, 6000 hoog: rond de 6 kolommen geeft ongeveer 1,41 : 1.
    expect(n).toBeGreaterThanOrEqual(5);
    expect(n).toBeLessThanOrEqual(7);
  });

  it('A4 staand: minder kolommen dan liggend', () => {
    const strip = tall(6000);
    const portrait = columnCount(strip, { ...OPTIONS, ratio: 0.7071 });
    expect(portrait).toBeLessThan(columnCount(strip, OPTIONS));
    expect(portrait).toBeGreaterThanOrEqual(2);
  });

  it('zelf gekozen aantal, begrensd op 1–60', () => {
    const strip = tall(1000);
    expect(columnCount(strip, { ...OPTIONS, colsAuto: false, cols: 4 })).toBe(4);
    expect(columnCount(strip, { ...OPTIONS, colsAuto: false, cols: 99 })).toBe(60);
    expect(columnCount(strip, { ...OPTIONS, colsAuto: false, cols: 0 })).toBe(1);
  });

  it('meerdere afbeeldingen: een veelvoud van het aantal per afbeelding', () => {
    const n = columnCount(tall(20000), { ...OPTIONS, mode: 'many', perImg: 3 });
    expect(n % 3).toBe(0);
    expect(n).toBeGreaterThan(3);
  });
});

describe('automatisch knippen', () => {
  it('verdeelt eerlijk en knipt alleen op witregels', () => {
    const img = fakeImage(400, { text: lines(0, 6000) });
    const strip = makeStrip([box(1, 0, 0, 400, 6000)], 16, new RowProfiles(img.read, 6000))!;
    const cuts = autoCuts(strip, OPTIONS, 10);
    const n = columnCount(strip, OPTIONS);
    expect(cuts).toHaveLength(n - 1);
    expect(cuts.map((c) => c.id)).toEqual(cuts.map((_, i) => 10 + i));
    for (const c of cuts) expect(strip.blank[toStrip(strip, c)!]).toBe(1);
    // Kolommen ongeveer even hoog (binnen 15 %).
    const cols = columnsOf(strip, [box(1, 0, 0, 400, 6000)], cuts, false);
    const heights = cols.map((c) => c.b - c.a);
    const avg = 6000 / n;
    for (const h of heights) expect(Math.abs(h - avg)).toBeLessThan(avg * 0.2);
  });

  it('zonder uitlijnen precies op het doel', () => {
    const img = fakeImage(400, { text: lines(0, 3000) });
    const strip = makeStrip([box(1, 0, 0, 400, 3000)], 16, new RowProfiles(img.read, 3000))!;
    const cuts = autoCuts(strip, { ...OPTIONS, snap: false, colsAuto: false, cols: 3 }, 1);
    expect(cuts.map((c) => c.sy)).toEqual([1000, 2000]);
  });

  it('knippen buiten hun kader of zonder kader vervallen', () => {
    const boxes = [box(1, 0, 100, 100, 100)];
    const cuts: Cut[] = [
      { id: 1, b: 1, sy: 150 },
      { id: 2, b: 1, sy: 250 },
      { id: 3, b: 2, sy: 150 },
    ];
    expect(keepValidCuts(boxes, cuts).map((c) => c.id)).toEqual([1]);
  });
});

describe('opmaak van de uitvoer', () => {
  const img = fakeImage(400, { text: lines(100, 2900) });
  const boxes = [box(1, 0, 0, 400, 3000)];
  const strip = makeStrip(boxes, 16, new RowProfiles(img.read, 3000))!;
  const cuts: Cut[] = [
    { id: 1, b: 1, sy: 1015 },
    { id: 2, b: 1, sy: 2005 },
  ];

  it('haalt lege rijen boven en onder de kolommen weg', () => {
    const cols = columnsOf(strip, boxes, cuts, true);
    expect(cols[0]!.a).toBe(100);
    expect(cols[2]!.b).toBeLessThanOrEqual(2900);
    expect(columnsOf(strip, boxes, cuts, false)[0]!.a).toBe(0);
  });

  it('één afbeelding: alle kolommen naast elkaar', () => {
    const layout = makeLayout(strip, boxes, cuts, OPTIONS)!;
    expect(layout.imgs).toHaveLength(1);
    const image = layout.imgs[0]!;
    expect(image.cols).toHaveLength(3);
    expect(image.w).toBe(3 * 400 + 2 * 40 + 2 * 32);
    expect(image.h).toBe(image.ch + 2 * 32);
  });

  it('meerdere afbeeldingen: allemaal even groot', () => {
    const layout = makeLayout(strip, boxes, cuts, { ...OPTIONS, mode: 'many', perImg: 2 })!;
    expect(layout.imgs.map((i) => i.cols.length)).toEqual([2, 1]);
    expect(layout.imgs[0]!.w).toBe(layout.imgs[1]!.w);
    expect(layout.imgs[0]!.h).toBe(layout.imgs[1]!.h);
    expect(layout.imgs[0]!.w).toBe(2 * 400 + 40 + 2 * 32);
  });

  it('zet elk stuk van de bron op de goede plek', () => {
    const two = [box(1, 100, 0, 200, 1000), box(2, 0, 2000, 400, 500)];
    const s = makeStrip(two, 16, new RowProfiles(img.read, 3000))!;
    const layout = makeLayout(s, two, [], { ...OPTIONS, trimTop: false })!;
    const pieces = piecesOf(layout, layout.imgs[0]!);
    expect(pieces).toEqual([
      { sx: 100, sy: 0, sw: 200, sh: 1000, dx: 32 + 100, dy: 32 },
      { sx: 0, sy: 2000, sw: 400, sh: 500, dx: 32, dy: 32 + 1016 },
    ]);
  });

  it('exacte verhouding: te breed krijgt wit eronder, te hoog wit links en rechts', () => {
    // Drie kolommen van 400 breed en ±1000 hoog: breder dan A4 staand, smaller dan 2 : 1.
    const wide = makeLayout(strip, boxes, cuts, { ...OPTIONS, exactRatio: true, ratio: 0.7071 })!;
    const im = wide.imgs[0]!;
    expect(Math.abs(im.w / im.h - 0.7071)).toBeLessThan(0.001);
    expect(im.ox).toBe(0);
    const plain = makeLayout(strip, boxes, cuts, OPTIONS)!.imgs[0]!;
    expect(im.w).toBe(plain.w);

    const tall = makeLayout(strip, boxes, cuts, { ...OPTIONS, exactRatio: true, ratio: 2 })!;
    const t2 = tall.imgs[0]!;
    expect(Math.abs(t2.w / t2.h - 2)).toBeLessThan(0.001);
    expect(t2.h).toBe(plain.h);
    expect(t2.ox).toBe(Math.round((t2.w - plain.w) / 2));
  });

  it('een bronvermelding maakt de afbeelding hoger en staat onderaan', () => {
    const cap = { fs: 13, font: '13px mono', lines: ['Bron: x'], h: 40 };
    const without = makeLayout(strip, boxes, cuts, OPTIONS, () => cap)!.imgs[0]!;
    expect(without.cap).toBeNull();
    const withCap = makeLayout(strip, boxes, cuts, { ...OPTIONS, caption: true }, () => cap)!;
    const im = withCap.imgs[0]!;
    expect(im.cap).toBe(cap);
    expect(im.h).toBe(without.h + 40);
    expect(im.capY).toBe(im.h - 32 - 40);
    // Met een exacte verhouding blijft hij onderaan.
    const exact = makeLayout(
      strip,
      boxes,
      cuts,
      { ...OPTIONS, caption: true, exactRatio: true, ratio: 0.7071 },
      () => cap,
    )!.imgs[0]!;
    expect(exact.capY).toBe(exact.h - 32 - 40);
  });

  it('zonder kolommen geen opmaak', () => {
    const empty = fakeImage(100, {});
    const b = [box(1, 0, 0, 100, 100)];
    const s = makeStrip(b, 16, new RowProfiles(empty.read, 100))!;
    expect(makeLayout(s, b, [], OPTIONS)).toBeNull();
  });
});

describe('te groot voor de browser', () => {
  it('meldt welke grens', () => {
    expect(sizeProblem(1000, 1000, 'png')).toBeNull();
    expect(sizeProblem(40000, 100, 'png')).toBe('side');
    expect(sizeProblem(20000, 20000, 'png')).toBe('area');
    expect(sizeProblem(17000, 100, 'webp')).toBe('webp');
    expect(sizeProblem(17000, 100, 'jpeg')).toBeNull();
  });
});

describe('regelhoogte', () => {
  it('de gewone hoogte van een tekstregel, ook met koppen en een foto ertussen', () => {
    // Regels van 20 px, twee koppen van 44 px en een "foto" van 400 px.
    const text: [number, number][] = [
      ...lines(0, 900, 20, 10),
      [950, 994],
      [1050, 1094],
      [1150, 1550],
      ...lines(1600, 2000, 20, 10),
    ];
    const img = fakeImage(300, { text });
    const strip = makeStrip([box(1, 0, 0, 300, 2000)], 16, new RowProfiles(img.read, 2000))!;
    expect(lineHeight(strip)).toBe(20);
  });

  it('te weinig tekst (een foto met drie regels): geen regelhoogte', () => {
    const img = fakeImage(300, { text: [[100, 500], ...lines(600, 700, 20, 10)] });
    const strip = makeStrip([box(1, 0, 0, 300, 800)], 16, new RowProfiles(img.read, 800))!;
    expect(lineHeight(strip)).toBeNull();
  });
});
