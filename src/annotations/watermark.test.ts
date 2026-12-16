import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { initialPages } from '../pages/plan';
import { canDraw } from './model';
import {
  CAP_HEIGHT,
  DEFAULT_WATERMARK,
  WATERMARK_COLORS,
  WATERMARK_OPACITY,
  sameWatermark,
  textWidth,
  watermarkLabel,
  watermarkPlan,
  watermarkProblem,
  watermarkShape,
  watermarkUnsupported,
  type Watermark,
} from './watermark';

const on = (change: Partial<Watermark> = {}): Watermark => ({
  ...DEFAULT_WATERMARK,
  on: true,
  text: 'CONCEPT',
  ...change,
});

/** Alle tekens die de standaardletter kan tekenen (zie `canDraw`), zonder regeleinde. */
function drawableChars(): string[] {
  const chars: string[] = [];
  for (let code = 0x20; code <= 0x2122; code += 1) {
    const char = String.fromCodePoint(code);
    if (char !== '\n' && canDraw(char)) chars.push(char);
  }
  return chars;
}

describe('de maten van de vette standaardletter', () => {
  it('zijn voor elk teken dat getekend kan worden gelijk aan die van pdf-lib', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const chars = drawableChars();
    expect(chars.length).toBeGreaterThan(200);
    for (const char of chars) {
      expect(textWidth(char), `teken ${char} (${char.codePointAt(0)})`).toBeCloseTo(
        font.widthOfTextAtSize(char, 1),
        6,
      );
    }
    expect(textWidth('CONCEPT')).toBeCloseTo(font.widthOfTextAtSize('CONCEPT', 1), 6);
    expect(CAP_HEIGHT * 1000).toBe(font.heightAtSize(1000, { descender: false }));
  });

  it('rekent een teken dat niet kan als een vraagteken', () => {
    expect(textWidth('中')).toBe(textWidth('?'));
  });
});

describe('watermarkShape', () => {
  /** Het midden van de hoofdletters en de vier hoeken van het tekstvlak, op de pagina. */
  function geometry(text: string, page: { width: number; height: number }) {
    const shape = watermarkShape(text, page)!;
    const rad = (shape.angle * Math.PI) / 180;
    const along = { x: Math.cos(rad), y: Math.sin(rad) };
    const up = { x: Math.sin(rad), y: -Math.cos(rad) };
    const length = textWidth(text) * shape.size;
    const cap = CAP_HEIGHT * shape.size;
    const at = (a: number, u: number) => ({
      x: shape.x + along.x * a + up.x * u,
      y: shape.y + along.y * a + up.y * u,
    });
    return {
      shape,
      length,
      cap,
      center: at(length / 2, cap / 2),
      corners: [at(0, 0), at(length, 0), at(0, cap), at(length, cap)],
    };
  }

  for (const [name, page] of [
    ['A4 staand', { width: 595, height: 842 }],
    ['A4 liggend', { width: 842, height: 595 }],
    ['vierkant', { width: 500, height: 500 }],
    ['smal en hoog', { width: 200, height: 900 }],
  ] as const) {
    it(`${name}: schuin omhoog langs de diagonaal, gecentreerd, en binnen de pagina`, () => {
      const { shape, center, corners, length } = geometry('VERTROUWELIJK', page);
      // Van linksonder naar rechtsboven: de hoek van de diagonaal, tegen de klok in (y omlaag).
      const diagonal = (Math.atan2(page.height, page.width) * 180) / Math.PI;
      expect(shape.angle).toBeCloseTo(-diagonal, 6);
      expect(center.x).toBeCloseTo(page.width / 2, 6);
      expect(center.y).toBeCloseTo(page.height / 2, 6);
      // Ruim binnen de pagina: het hele gedraaide vlak binnen 5% van elke rand.
      for (const corner of corners) {
        expect(corner.x).toBeGreaterThanOrEqual(page.width * 0.05 - 1e-6);
        expect(corner.x).toBeLessThanOrEqual(page.width * 0.95 + 1e-6);
        expect(corner.y).toBeGreaterThanOrEqual(page.height * 0.05 - 1e-6);
        expect(corner.y).toBeLessThanOrEqual(page.height * 0.95 + 1e-6);
      }
      // Niet langer dan 70% van de diagonaal.
      expect(length).toBeLessThanOrEqual(0.7 * Math.hypot(page.width, page.height) + 1e-6);
    });
  }

  it('blijft bij elke tekst en elk paginaformaat minstens 6% van de randen af', () => {
    const texts = [
      'I',
      'OK',
      'KOPIE',
      'VERTROUWELIJK',
      'CONCEPT – NIET VERSPREIDEN BUITEN DE AFDELING',
    ];
    const sizes = [
      { width: 595, height: 842 },
      { width: 842, height: 595 },
      { width: 500, height: 500 },
      { width: 100, height: 900 },
      { width: 2000, height: 60 },
      { width: 21, height: 21 },
    ];
    for (const text of texts) {
      for (const page of sizes) {
        for (const corner of geometry(text, page).corners) {
          const where = `${text} op ${page.width} × ${page.height}`;
          expect(corner.x, where).toBeGreaterThanOrEqual(page.width * 0.06 - 1e-6);
          expect(corner.x, where).toBeLessThanOrEqual(page.width * 0.94 + 1e-6);
          expect(corner.y, where).toBeGreaterThanOrEqual(page.height * 0.06 - 1e-6);
          expect(corner.y, where).toBeLessThanOrEqual(page.height * 0.94 + 1e-6);
        }
      }
    }
  });

  it('een kort woord wordt niet hoger dan een kwart van de korte kant', () => {
    const { shape } = geometry('KOPIE', { width: 595, height: 842 });
    expect(shape.size).toBeCloseTo(595 / 4, 6);
  });

  it('een lange tekst wordt kleiner, zodat hij op de pagina past', () => {
    const short = watermarkShape('CONCEPT', { width: 595, height: 842 })!;
    const long = watermarkShape('CONCEPT NIET VERSPREIDEN', { width: 595, height: 842 })!;
    expect(long.size).toBeLessThan(short.size);
  });

  it('geeft niets bij een lege tekst of een te kleine pagina', () => {
    expect(watermarkShape('', { width: 595, height: 842 })).toBeNull();
    expect(watermarkShape('CONCEPT', { width: 10, height: 842 })).toBeNull();
    expect(watermarkShape('CONCEPT', { width: 595, height: 19 })).toBeNull();
  });
});

describe('watermarkProblem en watermarkPlan', () => {
  const pages = initialPages(5);

  it('uit: geen probleem en geen watermerk', () => {
    expect(watermarkProblem(DEFAULT_WATERMARK, 5)).toBeNull();
    expect(watermarkPlan({ ...DEFAULT_WATERMARK, text: 'CONCEPT' }, pages)).toBeNull();
  });

  it('aan zonder tekst (of alleen spaties): een probleem, en geen watermerk', () => {
    expect(watermarkProblem(on({ text: '   ' }), 5)).toEqual({ code: 'noText' });
    expect(watermarkPlan(on({ text: '   ' }), pages)).toBeNull();
  });

  it('alle pagina’s: elke pagina van het plan, met de kleur en dekking van de keuze', () => {
    const plan = watermarkPlan(on({ color: 'red', strength: 'strong' }), pages)!;
    expect([...plan.keys]).toEqual(pages.map((page) => page.key));
    expect(plan.text).toBe('CONCEPT');
    expect(plan.color).toBe(WATERMARK_COLORS.red);
    expect(plan.opacity).toBe(WATERMARK_OPACITY.strong);
  });

  it('een bereik: alleen die pagina’s, geteld in de volgorde van het resultaat', () => {
    // Een plan in een andere volgorde: positie 1 is de pagina met sleutel 4.
    const shuffled = [pages[4]!, pages[0]!, pages[1]!, pages[2]!, pages[3]!];
    const plan = watermarkPlan(on({ scope: 'range', range: '1, 3-4' }), shuffled)!;
    expect([...plan.keys].sort()).toEqual(
      [shuffled[0]!.key, shuffled[2]!.key, shuffled[3]!.key].sort(),
    );
  });

  it('een bereik dat niet klopt: het probleem, en dan liever geen watermerk', () => {
    expect(watermarkProblem(on({ scope: 'range', range: '' }), 5)).toEqual({ code: 'empty' });
    expect(watermarkProblem(on({ scope: 'range', range: 'a' }), 5)).toEqual({
      code: 'invalid',
      part: 'a',
    });
    expect(watermarkProblem(on({ scope: 'range', range: '2, 9' }), 5)).toEqual({
      code: 'outOfRange',
      page: 9,
    });
    expect(watermarkPlan(on({ scope: 'range', range: '2, 9' }), pages)).toBeNull();
  });

  it('een bereik telt niet zolang Alle gekozen is', () => {
    expect(watermarkProblem(on({ scope: 'all', range: 'onzin' }), 5)).toBeNull();
  });

  it('witruimte wordt één spatie, en tekens die niet kunnen een vraagteken', () => {
    expect(watermarkLabel('  NIET\n  VERSPREIDEN ')).toBe('NIET VERSPREIDEN');
    const plan = watermarkPlan(on({ text: 'KOPIE 中' }), pages)!;
    expect(plan.text).toBe('KOPIE ?');
    expect(watermarkUnsupported(on({ text: 'KOPIE 中' }))).toEqual(['中']);
    expect(watermarkUnsupported({ ...DEFAULT_WATERMARK, text: '中' })).toEqual([]);
  });
});

describe('sameWatermark', () => {
  it('uit is uit, wat er verder ook staat', () => {
    expect(sameWatermark(DEFAULT_WATERMARK, { ...DEFAULT_WATERMARK, text: 'KOPIE' })).toBe(true);
  });

  it('ziet elke wijziging die het resultaat verandert, en niet meer dan dat', () => {
    const base = on();
    expect(sameWatermark(base, on())).toBe(true);
    expect(sameWatermark(base, on({ text: ' CONCEPT ' }))).toBe(true);
    expect(sameWatermark(base, { ...base, on: false })).toBe(false);
    expect(sameWatermark(base, on({ text: 'KOPIE' }))).toBe(false);
    expect(sameWatermark(base, on({ color: 'red' }))).toBe(false);
    expect(sameWatermark(base, on({ strength: 'light' }))).toBe(false);
    expect(sameWatermark(base, on({ scope: 'range', range: '1' }))).toBe(false);
    // Het bereik telt alleen als het gebruikt wordt.
    expect(sameWatermark(base, on({ range: '1' }))).toBe(true);
    expect(
      sameWatermark(on({ scope: 'range', range: '1' }), on({ scope: 'range', range: '2' })),
    ).toBe(false);
  });
});
