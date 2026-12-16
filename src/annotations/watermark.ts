import { parseRanges, type RangeProblem } from '../pages/ranges';
import type { PageItem } from '../pages/plan';
import type { Size } from './geometry';
import { drawableText, unsupportedChars } from './model';

/**
 * Een watermerk: één tekst, groot en schuin over de pagina, half doorzichtig. Het hoort bij het
 * hele document (niet bij één pagina) en gaat mee bij elke download, net als de annotaties. Het
 * staat los van ongedaan maken: anders werd elke getypte letter een eigen stap.
 */
export type WatermarkColor = 'gray' | 'red';
export type WatermarkStrength = 'light' | 'normal' | 'strong';

export type Watermark = {
  on: boolean;
  text: string;
  color: WatermarkColor;
  strength: WatermarkStrength;
  /** Alle pagina's, of alleen de pagina's in `range` (zoals "1-3, 5", nummers in het resultaat). */
  scope: 'all' | 'range';
  range: string;
};

export const DEFAULT_WATERMARK: Watermark = {
  on: false,
  text: '',
  color: 'gray',
  strength: 'normal',
  scope: 'all',
  range: '',
};

export const WATERMARK_COLORS: Record<WatermarkColor, string> = {
  gray: '#4b5563',
  red: '#d92d20',
};

/** Hoe sterk: de dekking. Ook bij sterk blijft de tekst eronder leesbaar. */
export const WATERMARK_OPACITY: Record<WatermarkStrength, number> = {
  light: 0.15,
  normal: 0.3,
  strong: 0.5,
};

/** De tekst zoals hij erop komt: witruimte (ook regeleinden) wordt één spatie. */
export function watermarkLabel(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** De tekens in het watermerk die niet getekend kunnen worden (die worden een vraagteken). */
export function watermarkUnsupported(watermark: Watermark): string[] {
  return watermark.on ? unsupportedChars(watermarkLabel(watermark.text)) : [];
}

/** Wat er niet klopt aan een aangezet watermerk, of `null`. Uit telt niet als probleem. */
export type WatermarkProblem = { code: 'noText' } | RangeProblem;

export function watermarkProblem(watermark: Watermark, pageCount: number): WatermarkProblem | null {
  if (!watermark.on) return null;
  if (watermarkLabel(watermark.text) === '') return { code: 'noText' };
  if (watermark.scope === 'all') return null;
  const parsed = parseRanges(watermark.range, pageCount);
  return parsed.ok ? null : parsed.error;
}

/** Wat er bij het opslaan nodig is: de tekst, kleur en dekking, en op welke pagina's (`PageItem.key`). */
export type WatermarkPlan = {
  text: string;
  color: string;
  opacity: number;
  keys: ReadonlySet<number>;
};

/**
 * Het watermerk voor deze pagina's, of `null` als er geen komt: uit, zonder tekst, of met
 * paginanummers die niet kloppen. Dan liever geen watermerk dan een op de verkeerde pagina's; de
 * bediening meldt het probleem (zie `watermarkProblem`).
 */
export function watermarkPlan(
  watermark: Watermark,
  pages: readonly PageItem[],
): WatermarkPlan | null {
  if (!watermark.on || watermarkProblem(watermark, pages.length)) return null;
  let keys: Set<number>;
  if (watermark.scope === 'all') {
    keys = new Set(pages.map((page) => page.key));
  } else {
    const parsed = parseRanges(watermark.range, pages.length);
    if (!parsed.ok) return null;
    keys = new Set(parsed.pages.map((position) => pages[position - 1]!.key));
  }
  return {
    text: drawableText(watermarkLabel(watermark.text)),
    color: WATERMARK_COLORS[watermark.color],
    opacity: WATERMARK_OPACITY[watermark.strength],
    keys,
  };
}

/** Of twee watermerken op hetzelfde resultaat uitkomen (voor "niet opgeslagen"). Uit is uit. */
export function sameWatermark(a: Watermark, b: Watermark): boolean {
  if (!a.on && !b.on) return true;
  return (
    a.on === b.on &&
    watermarkLabel(a.text) === watermarkLabel(b.text) &&
    a.color === b.color &&
    a.strength === b.strength &&
    a.scope === b.scope &&
    (a.scope === 'all' || a.range === b.range)
  );
}

/* Maten van de vette standaardletter (Helvetica Bold), in duizendsten van de lettergrootte */

/** Breedtes van de tekens 0x20 tot en met 0x7e. */
const ASCII = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
/** Breedtes van de tekens 0xa0 tot en met 0xff. */
const LATIN = [
  278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333,
  333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722,
  1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778,
  722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556,
  278, 278, 278, 278, 611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611,
  556,
];
/** De overige WinAnsi-tekens (zie `canDraw` in model.ts). */
const EXTRA_CHARS = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const EXTRA_WIDTHS = [
  556, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 611, 278, 278, 500, 500, 350, 556,
  1000, 333, 1000, 556, 333, 944, 500, 556,
];
const EXTRA = new Map([...EXTRA_CHARS].map((char, i) => [char, EXTRA_WIDTHS[i]!]));
/** Hoogte van een hoofdletter. */
export const CAP_HEIGHT = 0.718;

/** De breedte van een teken bij lettergrootte 1. Wat niet kan, wordt een vraagteken (611). */
function charWidth(char: string): number {
  const code = char.codePointAt(0)!;
  if (code >= 0x20 && code <= 0x7e) return ASCII[code - 0x20]! / 1000;
  if (code >= 0xa0 && code <= 0xff) return LATIN[code - 0xa0]! / 1000;
  return (EXTRA.get(char) ?? 611) / 1000;
}

/** De breedte van een tekst bij lettergrootte 1, in de vette standaardletter. */
export function textWidth(text: string): number {
  return [...text].reduce((sum, char) => sum + charWidth(char), 0);
}

/**
 * Waar het watermerk komt, op de pagina zoals je hem ziet (punten, oorsprong linksboven, y naar
 * beneden): het begin van de grondlijn (`x`, `y`), de lettergrootte, en de hoek in graden (met de
 * klok mee; schuin omhoog is dus negatief).
 */
export type WatermarkShape = { x: number; y: number; size: number; angle: number };

/**
 * Eén tekst, gecentreerd op de diagonaal van linksonder naar rechtsboven, hoogstens 70% van de
 * diagonaal lang en met lettergrootte hoogstens een kwart van de korte kant. Daarmee blijft het
 * hele gedraaide vlak vanzelf ruim binnen de pagina: in de breedte hoogstens
 * 0,7 · diagonaal · cos θ = 0,7 · breedte voor de tekst, plus 0,718 · kort / 4 · sin θ ≤ 0,18 ·
 * breedte voor de hoofdletterhoogte, samen dus ≤ 88% (en zo ook in de hoogte). `null` bij een
 * lege tekst of een pagina die te klein is.
 */
export function watermarkShape(text: string, page: Size): WatermarkShape | null {
  const { width: w, height: h } = page;
  const k = textWidth(text);
  if (k <= 0 || w < 20 || h < 20) return null;
  const theta = Math.atan2(h, w);
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const size = Math.min((0.7 * Math.hypot(w, h)) / k, Math.min(w, h) / 4);
  const length = k * size;
  const cap = CAP_HEIGHT * size;
  // Vanuit het midden een halve tekstlengte terug langs de tekst, en een halve hoofdletter omlaag.
  return {
    x: w / 2 - (length / 2) * cos + (cap / 2) * sin,
    y: h / 2 + (length / 2) * sin + (cap / 2) * cos,
    size,
    angle: (-theta * 180) / Math.PI,
  };
}
