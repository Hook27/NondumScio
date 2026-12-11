import * as lib from 'pdf-lib';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { makePng } from '../pdf/testPng';
import type { OcrWord } from '../pdf/ocrText';
import { autoCuts, makeLayout, makeStrip, RowProfiles } from './analysis';
import {
  a4Place,
  ocrDpi,
  pagesToPdf,
  pdfTextSize,
  pdfTitle,
  textPointsOnA4,
  TOO_SMALL_PT,
  wordsOnPage,
} from './pdf';
import { DEFAULT_OPTIONS } from './store';
import { fakeImage, lines } from './testImage';
import type { Box, ClipOptions } from './types';

const page = (w: number, h: number, words?: OcrWord[], ocrWidth?: number) => ({
  png: makePng(w, h),
  width: w,
  height: h,
  ...(words ? { words, ocrWidth } : {}),
});

/** De ruwe inhoud van een pagina (de opdrachten), om de tekstlaag te zien. */
async function contentOf(bytes: Uint8Array, index: number): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPages()[index]!.node.Contents();
  const streams = contents instanceof lib.PDFArray ? contents.asArray() : [contents];
  return streams
    .map((ref) => doc.context.lookup(ref))
    .map((s) =>
      s instanceof lib.PDFRawStream
        ? Buffer.from(lib.decodePDFRawStream(s).decode()).toString('latin1')
        : '',
    )
    .join('\n');
}

describe('PDF-uitvoer', () => {
  it('een A4-pagina per afbeelding, liggend of staand naar de afbeelding', async () => {
    const bytes = await pagesToPdf([page(300, 200), page(200, 300)], 'https://ad.nl/a');
    const doc = await PDFDocument.load(bytes);
    const sizes = doc.getPages().map((p) => p.getSize());
    expect(sizes.map(({ width, height }) => [Math.round(width), Math.round(height)])).toEqual([
      [842, 595],
      [595, 842],
    ]);
    expect(doc.getTitle()).toBe('https://ad.nl/a');
    // Zonder herkende woorden: geen tekst op de pagina.
    expect(await contentOf(bytes, 0)).not.toContain('Tj');
  });

  it('de titel: de URL, anders de naam van de screenshot', () => {
    expect(pdfTitle(' https://ad.nl/a ', 'shot.png')).toBe('https://ad.nl/a');
    expect(pdfTitle('  ', 'shot.png')).toBe('shot.png');
  });
});

describe('PDF met herkende tekst (OCR)', () => {
  it('de afbeelding staat in het midden: de woorden schuiven mee', () => {
    // Liggend 300 × 200 op A4 liggend (841,89 × 595,28): 561,26 hoog, 17,01 pt vanaf onder en boven.
    const place = a4Place(300, 200);
    expect(place.x).toBeCloseTo(0, 5);
    expect(place.page.height - place.y - place.height).toBeCloseTo(17.01, 2);
    // Herkend op een afbeelding die twee keer zo groot is (600 breed).
    const { words, factor } = wordsOnPage(
      [{ text: 'Hallo', x0: 100, y0: 50, x1: 200, y1: 70, line: { y0: 48, y1: 72 } }],
      place,
      600,
    );
    expect(factor).toBeCloseTo(841.89 / 600, 5);
    // Op de pagina (in punten vanaf linksboven): x = 100 × factor, y = 17,01 + 50 × factor.
    expect(words[0]!.x0 * factor).toBeCloseTo(100 * factor, 5);
    expect(words[0]!.y0 * factor).toBeCloseTo(17.01 + 50 * factor, 2);
    expect(words[0]!.line!.y1 * factor).toBeCloseTo(17.01 + 72 * factor, 2);
  });

  it('staand op A4 staand: de woorden schuiven naar rechts', () => {
    // 200 × 400 op A4 staand: 421 breed (842 hoog), 87 pt vanaf links.
    const place = a4Place(200, 400);
    const { words, factor } = wordsOnPage(
      [{ text: 'x', x0: 0, y0: 0, x1: 10, y1: 10 }],
      place,
      200,
    );
    expect(words[0]!.x0 * factor).toBeCloseTo(place.x, 5);
    expect(place.x).toBeCloseTo((595.28 - 421) / 2, 0);
    expect(words[0]!.y0 * factor).toBeCloseTo(0, 5);
  });

  it('zet de woorden als onzichtbare tekst op hun plek op de pagina', async () => {
    const hex = (s: string) => `<${Buffer.from(s, 'latin1').toString('hex').toUpperCase()}> Tj`;
    const words: OcrWord[] = [
      { text: 'Rechtbank', x0: 10, y0: 10, x1: 120, y1: 30 },
      { text: 'Haag', x0: 130, y0: 10, x1: 180, y1: 30 },
    ];
    // Een staande afbeelding (in het midden van A4 staand), herkend op dubbele grootte.
    const portrait = words.map((w) => ({
      ...w,
      x0: w.x0 * 2,
      x1: w.x1 * 2,
      y0: w.y0 * 2,
      y1: w.y1 * 2,
    }));
    const bytes = await pagesToPdf(
      [page(300, 200, words, 300), page(200, 400, portrait, 400), page(300, 200)],
      'x',
    );
    const first = await contentOf(bytes, 0);
    expect(first).toContain('3 Tr');
    expect(first).toContain(hex('Rechtbank'));
    expect(first).toContain(hex('Haag'));
    const xs = (content: string) =>
      [...content.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm/g)].map((m) => Number(m[1]));
    // Liggend: de afbeelding begint links op de pagina.
    expect(xs(first)[0]).toBeCloseTo(10 * (841.89 / 300), 1);
    // Staand: de afbeelding staat in het midden, dus het woord ook.
    const second = await contentOf(bytes, 1);
    const place = a4Place(200, 400);
    expect(xs(second)[0]).toBeCloseTo(place.x + 20 * (place.width / 400), 1);
    expect(await contentOf(bytes, 2)).not.toContain('Tj');
  });

  it('de resolutie voor de herkenning volgt de maat op het papier', () => {
    // 842 punten breed = 11,69 inch; 1684 beeldpunten = 144 per inch.
    expect(ocrDpi(300, 200, 1684)).toBe(144);
  });
});

describe('tekstgrootte op A4', () => {
  /** Een lang artikel van W breed, met regels van `line` px en half zo veel wit ertussen. */
  function article(W: number, H: number, line: number) {
    const img = fakeImage(W, { text: lines(0, H, line, line / 2) });
    const boxes: Box[] = [{ id: 1, x: 0, y: 0, w: W, h: H }];
    return { strip: makeStrip(boxes, 16, new RowProfiles(img.read, H))!, boxes };
  }
  const layoutOf = (a: ReturnType<typeof article>, o: ClipOptions) =>
    makeLayout(a.strip, a.boxes, autoCuts(a.strip, o, 2), o)!;
  const many = (perImg: number): ClipOptions => ({ ...DEFAULT_OPTIONS, mode: 'many', perImg });

  it('één afbeelding van een lang artikel: te klein, met een voorstel van zo min mogelijk pagina’s', () => {
    const a = article(600, 9000, 20);
    const size = pdfTextSize(layoutOf(a, DEFAULT_OPTIONS), a.boxes, DEFAULT_OPTIONS)!;
    expect(size.points).toBeLessThan(TOO_SMALL_PT);
    const advice = size.advice!;
    expect(advice.points).toBeGreaterThanOrEqual(8);
    expect(advice.pages).toBe(layoutOf(a, many(advice.perImg)).imgs.length);
    // Eén kolom meer per afbeelding haalt de 8 pt niet meer.
    expect(textPointsOnA4(layoutOf(a, many(advice.perImg + 1)), 20)).toBeLessThan(8);
  });

  it('groot genoeg: geen waarschuwing en geen voorstel', () => {
    const a = article(600, 9000, 20);
    const size = pdfTextSize(layoutOf(a, many(2)), a.boxes, many(2))!;
    expect(size.points).toBeGreaterThanOrEqual(TOO_SMALL_PT);
    expect(size.advice).toBeNull();
  });

  it('hangt niet af van de scherpte van de screenshot (1× of 2×)', () => {
    const one = article(600, 9000, 20);
    const two = article(1200, 18000, 40);
    const at = (a: ReturnType<typeof article>) =>
      pdfTextSize(layoutOf(a, DEFAULT_OPTIONS), a.boxes, DEFAULT_OPTIONS)!.points;
    expect(Math.abs(at(two) - at(one))).toBeLessThan(0.5);
  });

  it('zonder gewone tekstregels (alleen een foto): niets', () => {
    const img = fakeImage(600, { text: [[0, 3000]] });
    const boxes: Box[] = [{ id: 1, x: 0, y: 0, w: 600, h: 3000 }];
    const strip = makeStrip(boxes, 16, new RowProfiles(img.read, 3000))!;
    const layout = makeLayout(strip, boxes, autoCuts(strip, DEFAULT_OPTIONS, 2), DEFAULT_OPTIONS)!;
    expect(pdfTextSize(layout, boxes, DEFAULT_OPTIONS)).toBeNull();
  });
});
