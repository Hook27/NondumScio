import { layoutImage } from '../pdf/images';
import type { OcrWord } from '../pdf/ocrText';
import { autoCuts, lineHeight, makeLayout } from './analysis';
import type { CaptionBlock } from './caption';
import type { Box, ClipOptions, Layout, Strip } from './types';

/**
 * De afbeeldingen van Webpagina knippen als één PDF om te printen: een A4-pagina per afbeelding,
 * staand of liggend naar de afbeelding, met de afbeelding zo groot mogelijk in het midden (de witte
 * rand zit al in de afbeelding zelf); dezelfde indeling als Omzetten → Afbeeldingen → PDF. Met
 * herkende woorden komt er een onzichtbare tekstlaag over het beeld, zoals bij Redigeren: dan kun je
 * in de PDF zoeken en tekst kopiëren.
 */

/**
 * Eén pagina: het beeld (PNG) en zijn maat in beeldpunten, en eventueel de herkende woorden. Die
 * staan in beeldpunten van de afbeelding waarop herkend is (`ocrWidth` breed, zelfde verhouding),
 * want herkend wordt op 100 %, ook als het beeld in de PDF kleiner is.
 */
export type PdfPage = {
  png: Uint8Array;
  width: number;
  height: number;
  words?: readonly OcrWord[];
  ocrWidth?: number;
};

/** Waar een afbeelding van w × h beeldpunten op zijn A4-pagina komt (in punten, linksonder). */
export function a4Place(width: number, height: number) {
  return layoutImage(width, height, 1, 'a4', 0);
}

/** Onder zoveel punt is tekst op papier te klein om te lezen (een krant gebruikt ongeveer 9 pt). */
export const TOO_SMALL_PT = 7;
/** Een voorstel mikt op minstens zoveel punt. */
const ADVICE_PT = 8;

/**
 * Hoe groot een tekstregel van `line` beeldpunten in de screenshot op het A4 van de PDF wordt, in
 * punten. Alle afbeeldingen zijn even groot; de schaal van de uitvoer telt niet mee (die verandert
 * alleen de scherpte, niet de maat op papier).
 */
export function textPointsOnA4(layout: Layout, line: number): number {
  const im = layout.imgs[0]!;
  return (line * a4Place(im.w, im.h).width) / im.w;
}

/** Een voorstel: meerdere afbeeldingen met `perImg` kolommen elk, en wat dat oplevert. */
export type PdfAdvice = { perImg: number; points: number; pages: number };

/**
 * Wordt de tekst te klein, dan een voorstel: meerdere afbeeldingen (een A4-pagina elk) met zoveel
 * kolommen per afbeelding als kan terwijl de tekst minstens 8 pt wordt, dus zo min mogelijk pagina's.
 * Lukt dat niet, dan één kolom per afbeelding als de tekst daarmee groter wordt; anders niets.
 */
export function pdfAdvice(
  strip: Strip,
  boxes: readonly Box[],
  options: ClipOptions,
  line: number,
  points: number,
  columns: number,
  caption?: (w: number, index: number, count: number) => CaptionBlock,
): PdfAdvice | null {
  const from = Math.min(20, (options.mode === 'many' ? options.perImg : columns) - 1);
  let last: PdfAdvice | null = null;
  for (let perImg = from; perImg >= 1; perImg--) {
    const o: ClipOptions = { ...options, mode: 'many', perImg };
    const layout = makeLayout(strip, boxes, autoCuts(strip, o, 0), o, caption);
    if (!layout) continue;
    last = { perImg, points: textPointsOnA4(layout, line), pages: layout.imgs.length };
    if (last.points >= ADVICE_PT) return last;
  }
  return last && last.points > points ? last : null;
}

/** De tekstgrootte op A4 van de PDF en, als die te klein is, een voorstel; `null` zonder tekst. */
export function pdfTextSize(
  layout: Layout,
  boxes: readonly Box[],
  options: ClipOptions,
  caption?: (w: number, index: number, count: number) => CaptionBlock,
): { points: number; advice: PdfAdvice | null } | null {
  const line = lineHeight(layout.strip);
  if (line === null) return null;
  const points = textPointsOnA4(layout, line);
  const advice =
    points < TOO_SMALL_PT
      ? pdfAdvice(layout.strip, boxes, options, line, points, layout.cols.length, caption)
      : null;
  return { points, advice };
}

/**
 * De resolutie (beeldpunten per inch op het papier) van een afbeelding van `ocrWidth` breed op de
 * A4-pagina van een afbeelding van w × h: de herkenning gebruikt dat als maat voor de letters.
 */
export function ocrDpi(width: number, height: number, ocrWidth: number): number {
  return Math.round((ocrWidth / a4Place(width, height).width) * 72);
}

/**
 * Zet woorden van de afbeelding om naar de pagina: de afbeelding staat niet in de linkerbovenhoek
 * maar in het midden. Uitgedrukt in beeldpunten van de herkende afbeelding, met `factor` punten per
 * beeldpunt, zodat de tekstlaag van Redigeren ze ongewijzigd kan neerzetten.
 */
export function wordsOnPage(
  words: readonly OcrWord[],
  place: ReturnType<typeof a4Place>,
  ocrWidth: number,
): { words: OcrWord[]; factor: number } {
  const factor = place.width / ocrWidth;
  const left = place.x / factor;
  const top = (place.page.height - place.y - place.height) / factor;
  return {
    factor,
    words: words.map((w) => ({
      ...w,
      x0: w.x0 + left,
      x1: w.x1 + left,
      y0: w.y0 + top,
      y1: w.y1 + top,
      ...(w.line ? { line: { y0: w.line.y0 + top, y1: w.line.y1 + top } } : {}),
    })),
  };
}

/** Maakt de PDF: een A4-pagina per afbeelding, met de titel, en waar woorden zijn een tekstlaag. */
export async function pagesToPdf(pages: readonly PdfPage[], title: string): Promise<Uint8Array> {
  const lib = await import('pdf-lib');
  const { addTextLayer } = await import('../pdf/ocrText');
  const doc = await lib.PDFDocument.create();
  doc.setTitle(title);
  let font: Awaited<ReturnType<typeof doc.embedFont>> | null = null;
  for (const p of pages) {
    const image = await doc.embedPng(p.png);
    const place = a4Place(p.width, p.height);
    const page = doc.addPage([place.page.width, place.page.height]);
    page.drawImage(image, { x: place.x, y: place.y, width: place.width, height: place.height });
    if (p.words && p.words.length > 0 && p.ocrWidth) {
      font ??= await doc.embedFont(lib.StandardFonts.Helvetica);
      const shifted = wordsOnPage(p.words, place, p.ocrWidth);
      addTextLayer(lib, page, font, shifted.words, shifted.factor);
    }
  }
  return doc.save();
}

/** De titel van de PDF: de URL uit de bronvermelding, anders de naam van de screenshot. */
export function pdfTitle(url: string, fileName: string): string {
  return url.trim() || fileName;
}
