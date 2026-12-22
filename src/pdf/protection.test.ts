import { beforeAll, describe, expect, it } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { readProtection } from './protection';
import { LOCK_NAMES, lockPdf, makePdfToLock } from './testLocked';

/** Met de echte pdf.js: de herkenning hangt aan wat die over een bestand vertelt. */
let pdfjs: typeof import('pdfjs-dist');
beforeAll(async () => {
  pdfjs =
    (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as typeof import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    '../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    import.meta.url,
  ).href;
});

async function opened<T>(bytes: Uint8Array, read: (pdf: PDFDocumentProxy) => Promise<T>) {
  const task = pdfjs.getDocument({ data: bytes });
  try {
    return await read(await task.promise);
  } finally {
    await task.destroy();
  }
}

describe('readProtection', () => {
  it('een gewone PDF is niet beveiligd, ook niet als hij ondertekend is', async () => {
    expect(await opened(await makePdfToLock(), readProtection)).toBeNull();
    expect(await opened(await makePdfToLock({ signature: 'signed' }), readProtection)).toBeNull();
  });

  it.each(LOCK_NAMES)('herkent een PDF met beperkingen (%s)', async (lock) => {
    const bytes = await lockPdf(await makePdfToLock(), lock);
    expect(await opened(bytes, readProtection)).toEqual({ signed: false });
  });

  it('ziet een echte handtekening, maar niet een leeg veld ervoor', async () => {
    const signed = await lockPdf(await makePdfToLock({ signature: 'signed' }));
    expect(await opened(signed, readProtection)).toEqual({ signed: true });

    const empty = await lockPdf(await makePdfToLock({ signature: 'empty' }));
    expect(
      await opened(empty, async (pdf) => {
        // Hierom niet `IsSignaturesPresent`: die is ook bij een leeg veld waar.
        const { info } = await pdf.getMetadata();
        return [
          (info as { IsSignaturesPresent?: boolean }).IsSignaturesPresent,
          await readProtection(pdf),
        ];
      }),
    ).toEqual([true, { signed: false }]);
  });

  it('kan het niet gelezen worden, dan geen fout: het opslaan meldt het dan zelf', async () => {
    const broken = { getMetadata: () => Promise.reject(new Error('stuk')) };
    expect(await readProtection(broken as unknown as PDFDocumentProxy)).toBeNull();
    const half = {
      getMetadata: async () => ({ info: { EncryptFilterName: 'Standard' } }),
      getSignatures: () => Promise.reject(new Error('stuk')),
    };
    expect(await readProtection(half as unknown as PDFDocumentProxy)).toEqual({ signed: false });
  });
});
