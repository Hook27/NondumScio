import { PDFDocument, PDFName } from 'pdf-lib';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initialPages } from '../pages/plan';
import { decryptPdf } from './qpdf';
import { buildPdf } from './save';
import { LOCK_NAMES, lockPdf, makePdfToLock } from './testLocked';

/** Het echte qpdf, in Node: van versleuteld bestand tot opgeslagen PDF. */

let pdfjs: typeof import('pdfjs-dist');
beforeAll(async () => {
  pdfjs =
    (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as typeof import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    '../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    import.meta.url,
  ).href;
});

// Mislukt qpdf in Node, dan zet het de afsluitcode van het hele proces: dat is hier geen fout.
afterEach(() => {
  process.exitCode = undefined;
});

/** Wat een andere PDF-lezer ervan ziet. */
async function describePdf(bytes: Uint8Array) {
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const pdf = await task.promise;
  const text: string[] = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const { items } = await (await pdf.getPage(n)).getTextContent();
    text.push(items.map((item) => ('str' in item ? item.str : '')).join(''));
  }
  const info = (await pdf.getMetadata()).info as Record<string, unknown>;
  const outline = ((await pdf.getOutline()) ?? []).map((item) => item.title);
  await task.destroy();
  return { text, title: info.Title, outline, encryption: info.EncryptFilterName ?? null };
}

/** Een PDF met twee pagina's, een titel en twee bladwijzers. */
async function withBookmarks() {
  const sources = new Map([
    [1, await makePdfToLock({ pages: 1 })],
    [2, await makePdfToLock({ pages: 1, title: 'Ander' })],
  ]);
  const pages = [...initialPages(1, 1, 0), ...initialPages(1, 2, 1)];
  return buildPdf(sources, pages, {
    bookmarks: [
      { doc: 1, title: 'Inleiding' },
      { doc: 2, title: 'Conclusie café' },
    ],
  });
}

describe('decryptPdf', () => {
  it.each(LOCK_NAMES)(
    'haalt de beveiliging eraf en houdt tekst, titel en bladwijzers (%s)',
    async (lock) => {
      const expected = {
        text: ['Pagina 1', 'Pagina 1'],
        title: 'Jaarverslag één',
        outline: ['Inleiding', 'Conclusie café'],
        encryption: null,
      };
      const locked = await lockPdf(await withBookmarks(), lock);
      expect(await describePdf(locked)).toEqual({ ...expected, encryption: 'Standard' });
      // Zonder qpdf weigert het opslaan (daar gaat het hier om).
      await expect(buildPdf(new Map([[1, locked]]), initialPages(2, 1))).rejects.toMatchObject({
        code: 'encrypted',
      });

      const unlocked = await decryptPdf(locked);
      expect(await describePdf(unlocked)).toEqual(expected);
      const saved = await buildPdf(new Map([[1, unlocked]]), initialPages(2, 1));
      expect(await describePdf(saved)).toEqual(expected);
    },
  );

  it.each(['aes-128', 'aes-256'] as const)(
    'metadata die in het beveiligde bestand onversleuteld staat, blijft leesbaar (%s)',
    async (lock) => {
      const xmp =
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
        '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:source>archief 12</dc:source>' +
        '</rdf:Description></rdf:RDF></x:xmpmeta>';
      const doc = await PDFDocument.load(await makePdfToLock());
      doc.catalog.set(
        PDFName.of('Metadata'),
        doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })),
      );
      const locked = await lockPdf(await doc.save(), lock, '', ['--cleartext-metadata']);
      expect(new TextDecoder('latin1').decode(locked)).toContain('archief 12');

      const unlocked = await decryptPdf(locked);
      expect((await describePdf(unlocked)).text).toEqual(['Pagina 1', 'Pagina 2']);
      const task = pdfjs.getDocument({ data: unlocked });
      const { metadata } = await (await task.promise).getMetadata();
      expect(metadata?.get('dc:source')).toBe('archief 12');
      await task.destroy();
    },
  );

  it('laat een handtekening staan (die is daarna wel ongeldig)', async () => {
    const locked = await lockPdf(await makePdfToLock({ signature: 'signed' }));
    const doc = await PDFDocument.load(await decryptPdf(locked));
    const [field] = doc.getForm().getFields();
    expect(field!.getName()).toBe('Handtekening');
    expect(field!.acroField.V()).toBeDefined();
  });

  it('weigert een PDF met een wachtwoord op het openen', async () => {
    const closed = await lockPdf(await makePdfToLock(), 'aes-256', 'geheim');
    await expect(decryptPdf(closed)).rejects.toThrow('qpdf stopte met code 2');
  });

  it('geeft een fout bij onzin, geen leeg bestand', async () => {
    await expect(decryptPdf(new TextEncoder().encode('%PDF-1.7 onzin'))).rejects.toThrow();
  });
});
