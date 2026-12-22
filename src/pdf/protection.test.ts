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
  it('een gewone PDF: niets te vragen', async () => {
    expect(await opened(await makePdfToLock(), readProtection)).toBeNull();
  });

  it.each(LOCK_NAMES)('herkent een PDF met beperkingen (%s)', async (lock) => {
    const bytes = await lockPdf(await makePdfToLock(), lock);
    expect(await opened(bytes, readProtection)).toEqual({ locked: true, signed: false });
  });

  // De tweede is de vorm van Europese handtekeningen (PAdES).
  it.each(['adbe.pkcs7.detached', 'ETSI.CAdES.detached'])(
    'ziet een handtekening, met en zonder beveiliging (%s)',
    async (subFilter) => {
      const signed = () => makePdfToLock({ signature: 'signed', subFilter });
      expect(await opened(await signed(), readProtection)).toEqual({ locked: false, signed: true });
      expect(await opened(await lockPdf(await signed()), readProtection)).toEqual({
        locked: true,
        signed: true,
      });
    },
  );

  it('een leeg veld voor een handtekening telt niet, met en zonder beveiliging', async () => {
    const read = async (pdf: PDFDocumentProxy) => {
      // Hierom niet `IsSignaturesPresent`: die is ook bij een leeg veld waar.
      const { info } = await pdf.getMetadata();
      const { IsSignaturesPresent } = info as { IsSignaturesPresent?: boolean };
      return [IsSignaturesPresent, await readProtection(pdf)];
    };
    const empty = () => makePdfToLock({ signature: 'empty' });
    expect(await opened(await empty(), read)).toEqual([true, null]);
    expect(await opened(await lockPdf(await empty()), read)).toEqual([
      true,
      { locked: true, signed: false },
    ]);
  });

  it('kan iets niet gelezen worden, dan geen fout, en telt de rest nog mee', async () => {
    const fail = () => Promise.reject(new Error('stuk'));
    const locked = async () => ({ info: { EncryptFilterName: 'Standard' } });
    const read = (getMetadata: unknown, getSignatures: unknown) =>
      readProtection({ getMetadata, getSignatures } as unknown as PDFDocumentProxy);
    expect(await read(fail, fail)).toBeNull();
    expect(await read(locked, fail)).toEqual({ locked: true, signed: false });
    expect(await read(fail, async () => [{}])).toEqual({ locked: false, signed: true });
  });
});
