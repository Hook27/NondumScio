import { PDFDict, PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { CAP_HEIGHT, type WatermarkPlan } from '../annotations/watermark';
import { initialPages, rotatePages, type PageItem } from '../pages/plan';
import { buildParts, buildPdf } from './save';

/** Pagina's met eigen maten, sommige in het bestand zelf gedraaid (/Rotate). */
async function makeSource(pages: { size: [number, number]; rotate?: number }[]) {
  const doc = await PDFDocument.create();
  for (const { size, rotate } of pages) {
    const page = doc.addPage(size);
    if (rotate) page.setRotation(degrees(rotate));
  }
  return new Uint8Array(await doc.save());
}

const plan = (pages: readonly PageItem[], text = 'CONCEPT'): WatermarkPlan => ({
  text,
  color: '#d92d20',
  opacity: 0.3,
  keys: new Set(pages.map((page) => page.key)),
});

/** De echte pdf.js (de uitvoering voor Node), zoals de app hem ook leest. */
async function openWithPdfjs(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    '../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    import.meta.url,
  ).href;
  return pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
}

/**
 * Het watermerk op elke pagina zoals je hem ziet (met /Rotate en de extra draaiing): de tekst, het
 * midden van de hoofdletters, de richting in graden (met de klok mee, y omlaag) en de maat van de
 * pagina. `null` voor een pagina zonder tekst.
 */
async function watermarksOf(bytes: Uint8Array) {
  const pdf = await openWithPdfjs(bytes);
  const result = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const items = (await page.getTextContent()).items.filter((item) => 'str' in item && item.str);
    if (items.length === 0) {
      result.push(null);
      continue;
    }
    const item = items[0] as { str: string; transform: number[]; width: number };
    const [a, b, , , e, f] = item.transform as [number, number, number, number, number, number];
    const size = Math.hypot(a, b);
    const along = { x: a / size, y: b / size };
    const up = { x: -along.y, y: along.x };
    const center = {
      x: e + (along.x * item.width) / 2 + (up.x * CAP_HEIGHT * size) / 2,
      y: f + (along.y * item.width) / 2 + (up.y * CAP_HEIGHT * size) / 2,
    };
    const [vx, vy] = viewport.convertToViewportPoint(center.x, center.y);
    const [ox, oy] = viewport.convertToViewportPoint(0, 0);
    const [dx, dy] = viewport.convertToViewportPoint(along.x, along.y);
    result.push({
      text: items.map((i) => (i as { str: string }).str).join(''),
      center: { x: vx, y: vy },
      angle: (Math.atan2(dy - oy, dx - ox) * 180) / Math.PI,
      page: { width: viewport.width, height: viewport.height },
    });
    page.cleanup();
  }
  await pdf.loadingTask.destroy();
  return result;
}

/** Of de pagina een ExtGState met deze dekking voor vullen (/ca) heeft. */
async function hasOpacity(bytes: Uint8Array, index: number, opacity: number) {
  const doc = await PDFDocument.load(bytes);
  const states = doc.getPage(index).node.Resources()?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  if (!states) return false;
  return states.entries().some(([, value]) => {
    const state = doc.context.lookup(value);
    return (
      state instanceof PDFDict &&
      (state.lookupMaybe(PDFName.of('ca'), PDFNumber)?.asNumber() ?? -1) === opacity
    );
  });
}

/** Verwacht: schuin langs de diagonaal van wat je ziet, en midden op de pagina. */
function expectOnDiagonal(mark: Awaited<ReturnType<typeof watermarksOf>>[number] | undefined) {
  expect(mark).not.toBeNull();
  const { center, angle, page } = mark!;
  expect(angle).toBeCloseTo((-Math.atan2(page.height, page.width) * 180) / Math.PI, 1);
  expect(Math.abs(center.x - page.width / 2)).toBeLessThan(1);
  expect(Math.abs(center.y - page.height / 2)).toBeLessThan(1);
}

describe('het watermerk in de PDF', () => {
  it('staat op de gekozen pagina’s, en alleen daar, als gewone tekst', async () => {
    const pages = initialPages(3);
    const source = await makeSource([
      { size: [595, 842] },
      { size: [595, 842] },
      { size: [595, 842] },
    ]);
    const bytes = await buildPdf(new Map([[0, source]]), pages, {
      watermark: plan([pages[0]!, pages[2]!]),
    });
    const marks = await watermarksOf(bytes);
    expect(marks.map((mark) => mark?.text ?? null)).toEqual(['CONCEPT', null, 'CONCEPT']);
    expectOnDiagonal(marks[0]);
    expectOnDiagonal(marks[2]);
  });

  it('is half doorzichtig, met de gekozen dekking', async () => {
    const pages = initialPages(2);
    const source = await makeSource([{ size: [595, 842] }, { size: [595, 842] }]);
    const bytes = await buildPdf(new Map([[0, source]]), pages, {
      watermark: plan([pages[0]!]),
    });
    expect(await hasOpacity(bytes, 0, 0.3)).toBe(true);
    expect(await hasOpacity(bytes, 1, 0.3)).toBe(false);
  });

  it('loopt van linksonder naar rechtsboven zoals je de pagina ziet: liggend, gedraaid in het bestand of in het plan', async () => {
    const source = await makeSource([
      { size: [842, 595] },
      { size: [595, 842], rotate: 90 },
      { size: [595, 842] },
      { size: [595, 842], rotate: 270 },
      { size: [400, 900], rotate: 180 },
    ]);
    // Pagina 3 en 4 krijgen in het plan nog een kwartslag rechtsom.
    const start = initialPages(5);
    const pages = rotatePages(start, new Set([start[2]!.key, start[3]!.key]), 90);
    const bytes = await buildPdf(new Map([[0, source]]), pages, { watermark: plan(pages) });
    const marks = await watermarksOf(bytes);
    expect(marks.map((mark) => mark!.page)).toEqual([
      { width: 842, height: 595 },
      { width: 842, height: 595 },
      { width: 842, height: 595 },
      { width: 595, height: 842 },
      { width: 400, height: 900 },
    ]);
    for (const mark of marks) expectOnDiagonal(mark);
  });

  it('gaat mee met verplaatste pagina’s en slaat weggehaalde over', async () => {
    const start = initialPages(3);
    const source = await makeSource([
      { size: [595, 842] },
      { size: [595, 842] },
      { size: [595, 842] },
    ]);
    // Alleen de pagina met sleutel 2, die vooraan komt; pagina 1 is weggehaald.
    const pages = [start[2]!, start[1]!];
    const bytes = await buildPdf(new Map([[0, source]]), pages, {
      watermark: plan([start[2]!, start[0]!]),
    });
    expect((await watermarksOf(bytes)).map((mark) => mark?.text ?? null)).toEqual([
      'CONCEPT',
      null,
    ]);
  });

  it('werkt bij samenvoegen van meer bestanden', async () => {
    const a = await makeSource([{ size: [595, 842] }]);
    const b = await makeSource([{ size: [842, 595] }, { size: [595, 842] }]);
    const pages = [...initialPages(1, 0, 0), ...initialPages(2, 1, 1)];
    const bytes = await buildPdf(
      new Map([
        [0, a],
        [1, b],
      ]),
      pages,
      { watermark: plan([pages[0]!, pages[1]!]) },
    );
    const marks = await watermarksOf(bytes);
    expect(marks.map((mark) => mark?.text ?? null)).toEqual(['CONCEPT', 'CONCEPT', null]);
    expectOnDiagonal(marks[1]);
  });

  it('werkt bij splitsen: elk deel heeft het op zijn eigen pagina’s', async () => {
    const pages = initialPages(4);
    const source = await makeSource([
      { size: [595, 842] },
      { size: [595, 842] },
      { size: [595, 842] },
      { size: [595, 842] },
    ]);
    const parts = await buildParts(
      new Map([[0, source]]),
      [pages.slice(0, 2), pages.slice(2)],
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      plan([pages[1]!, pages[2]!]),
    );
    expect((await watermarksOf(parts[0]!)).map((mark) => mark?.text ?? null)).toEqual([
      null,
      'CONCEPT',
    ]);
    expect((await watermarksOf(parts[1]!)).map((mark) => mark?.text ?? null)).toEqual([
      'CONCEPT',
      null,
    ]);
  });

  it('zonder watermerk blijft de pagina zonder tekst', async () => {
    const pages = initialPages(1);
    const source = await makeSource([{ size: [595, 842] }]);
    const bytes = await buildPdf(new Map([[0, source]]), pages, { watermark: null });
    expect(await watermarksOf(bytes)).toEqual([null]);
  });
});
