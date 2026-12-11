import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { makePng } from '../pdf/testPng';
import { pagesToPdf, pdfTitle } from './pdf';

describe('PDF-uitvoer', () => {
  it('een A4-pagina per afbeelding, liggend of staand naar de afbeelding', async () => {
    const bytes = await pagesToPdf([makePng(300, 200), makePng(200, 300)], 'https://ad.nl/a');
    const doc = await PDFDocument.load(bytes);
    const sizes = doc.getPages().map((p) => p.getSize());
    expect(sizes.map(({ width, height }) => [Math.round(width), Math.round(height)])).toEqual([
      [842, 595],
      [595, 842],
    ]);
    expect(doc.getTitle()).toBe('https://ad.nl/a');
  });

  it('de titel: de URL, anders de naam van de screenshot', () => {
    expect(pdfTitle(' https://ad.nl/a ', 'shot.png')).toBe('https://ad.nl/a');
    expect(pdfTitle('  ', 'shot.png')).toBe('shot.png');
  });
});
