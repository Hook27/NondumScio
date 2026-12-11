import { describe, expect, it } from 'vitest';
import { paintedImage } from './testImage';
import { trimBox } from './trim';
import type { Box, PixelSource } from './types';

const GRAY = [233, 236, 239] as const;
const WHITE = [255, 255, 255] as const;
const INK = [30, 30, 30] as const;
const NAVY = [29, 53, 87] as const;

/** Een webpagina: grijs, met een witte kaart (100–500 × 50–950) en daarin tekstregels (140–460). */
const page = paintedImage((x, y) => {
  if (x < 100 || x >= 500 || y < 50 || y >= 950) return GRAY;
  const text = x >= 140 && x < 460 && y >= 100 && y < 900 && y % 30 < 16 && x % 7 < 5;
  return text ? INK : WHITE;
});

const box = (x: number, y: number, w: number, h: number): Box => ({ id: 7, x, y, w, h });

describe('witranden bijsnijden', () => {
  it('pelt het grijs en dan het wit weg, met een kleine marge om de tekst', () => {
    const out = trimBox(page, box(0, 0, 600, 1000))!;
    // De tekst: x 140–459, y 100–885. Precies 8 px wit eromheen.
    expect(out).toEqual({ id: 7, x: 132, y: 92, w: 336, h: 802 });
    expect(out.id).toBe(7);
    // De tekst loopt van x 140 tot 459 en van y 100 tot ±895; marge hooguit 8 px, alleen in wit.
    expect(out.x).toBeGreaterThanOrEqual(132);
    expect(out.x).toBeLessThanOrEqual(140);
    expect(out.x + out.w).toBeGreaterThanOrEqual(459);
    expect(out.x + out.w).toBeLessThanOrEqual(468);
    expect(out.y).toBeGreaterThanOrEqual(92);
    expect(out.y).toBeLessThanOrEqual(100);
    expect(out.y + out.h).toBeLessThanOrEqual(905);
  });

  it('een breed en een smal kader geven hetzelfde resultaat', () => {
    const wide = trimBox(page, box(0, 0, 600, 1000))!;
    const narrow = trimBox(page, box(110, 60, 380, 880))!;
    expect(narrow).toEqual(wide);
  });

  it('een effen gekleurde banner blijft staan', () => {
    const banner = paintedImage((x, y) =>
      x >= 50 && x < 350 && y >= 40 && y < 120 ? NAVY : WHITE,
    );
    const out = trimBox(banner, box(0, 0, 400, 200))!;
    // De banner zelf (50–349 × 40–119) blijft heel, met hooguit 8 px wit eromheen.
    expect(out.x).toBeLessThanOrEqual(50);
    expect(out.x).toBeGreaterThanOrEqual(42);
    expect(out.x + out.w).toBeGreaterThanOrEqual(350);
    expect(out.y).toBeLessThanOrEqual(40);
    expect(out.y + out.h).toBeGreaterThanOrEqual(120);
  });

  it('een donkere site: de donkere buitenrand wordt ook gepeld', () => {
    const dark = paintedImage((x, y) => {
      const text = x >= 100 && x < 300 && y >= 100 && y < 300 && y % 20 < 10;
      return text ? WHITE : NAVY;
    });
    const out = trimBox(dark, box(0, 0, 400, 400))!;
    expect(out.x).toBeGreaterThanOrEqual(92);
    expect(out.x + out.w).toBeLessThanOrEqual(308);
  });

  it('niets bij te snijden: null', () => {
    // Precies om de tekst: rij 100 tot en met 885, kolom 140 tot en met 459.
    expect(trimBox(page, box(140, 100, 320, 786))).toBeNull();
  });

  it('leest bij een groot kader alleen de randen, niet het hele kader', () => {
    // Een lang artikel, ruim omkaderd: 40 px grijs en 40 px wit naast de tekst (80–1419).
    const long = paintedImage((x, y) => {
      if (x < 40 || x >= 1460 || y < 40 || y >= 19960) return GRAY;
      const text = x >= 80 && x < 1420 && y >= 90 && y < 19900 && y % 30 < 16 && x % 7 < 5;
      return text ? INK : WHITE;
    });
    let pixels = 0;
    const counted: PixelSource = (x, y, w, h) => {
      pixels += w * h;
      return long(x, y, w, h);
    };
    const out = trimBox(counted, box(0, 0, 1500, 20000))!;
    // De tekst: x 80 tot en met 1418 (x % 7 < 5), vanaf y 90. Precies 8 px wit eromheen.
    expect(out.x).toBe(72);
    expect(out.x + out.w).toBe(1427);
    expect(out.y).toBe(82);
    // Alleen stroken langs de randen: vroeger werd elke ronde (hier drie) het hele kader gelezen.
    expect(pixels).toBeLessThan(1500 * 20000 * 0.25);
  });

  it('blijft binnen het oude kader', () => {
    const out = trimBox(page, box(135, 95, 330, 810));
    if (out) {
      expect(out.x).toBeGreaterThanOrEqual(135);
      expect(out.y).toBeGreaterThanOrEqual(95);
      expect(out.x + out.w).toBeLessThanOrEqual(465);
      expect(out.y + out.h).toBeLessThanOrEqual(905);
    }
  });
});
