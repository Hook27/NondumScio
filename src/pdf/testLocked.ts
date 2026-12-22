import { PDFDocument, PDFHexString, PDFName, StandardFonts } from 'pdf-lib';
import { runQpdf } from './qpdf';

/** Alleen voor tests (ook de browsertests): beveiligde en ondertekende PDF's maken. */

/** De soorten versleuteling die in gewone PDF's voorkomen, zoals qpdf ze maakt. */
const LOCKS = {
  'rc4-128': ['128', '--use-aes=n'],
  'aes-128': ['128', '--use-aes=y'],
  'aes-256': ['256'],
} as const;
export type Lock = keyof typeof LOCKS;
export const LOCK_NAMES = Object.keys(LOCKS) as Lock[];

/**
 * Versleutelt een PDF: hij gaat open zonder wachtwoord, maar wijzigen mag niet. Met `password` is er
 * wel een wachtwoord nodig om hem te openen. De objecten staan in objectstromen, zoals in de meeste
 * PDF's van nu. `extra`: meer opties van qpdf bij `--encrypt`.
 */
export function lockPdf(
  bytes: Uint8Array,
  lock: Lock = 'aes-256',
  password = '',
  extra: readonly string[] = [],
) {
  const [bits, ...cipher] = LOCKS[lock];
  return runQpdf(bytes, [
    '--allow-weak-crypto',
    '--object-streams=generate',
    '--encrypt',
    password,
    'eigenaar',
    bits,
    ...cipher,
    '--modify=none',
    ...extra,
    '--',
  ]);
}

/**
 * Een PDF met tekst ("Pagina 1", …) en een titel. Met `signature` staat er een veld voor een
 * digitale handtekening in: getekend, of nog leeg. De handtekening zelf is niet echt, maar heeft de
 * opbouw waaraan een PDF-lezer hem herkent.
 */
export async function makePdfToLock({
  pages = 2,
  title = 'Jaarverslag één',
  signature,
  subFilter = 'adbe.pkcs7.detached',
}: {
  pages?: number;
  title?: string;
  signature?: 'signed' | 'empty';
  subFilter?: string;
} = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= pages; n += 1) {
    doc.addPage([595, 842]).drawText(`Pagina ${n}`, { x: 60, y: 760, size: 24, font });
  }
  doc.setTitle(title);
  if (signature) {
    const { context } = doc;
    const page = doc.getPage(0);
    const field = context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Sig',
      T: PDFHexString.fromText('Handtekening'),
      Rect: [60, 60, 260, 120],
      P: page.ref,
    });
    if (signature === 'signed') {
      field.set(
        PDFName.of('V'),
        context.register(
          context.obj({
            Type: 'Sig',
            Filter: 'Adobe.PPKLite',
            SubFilter: subFilter,
            ByteRange: [0, 100, 200, 100],
            // Zo lang als een echte: van een heel korte blijft bij AES in pdf.js niets over.
            Contents: PDFHexString.of('3082010a'.repeat(400)),
          }),
        ),
      );
    }
    const ref = context.register(field);
    page.node.set(PDFName.of('Annots'), context.obj([ref]));
    doc.catalog.set(
      PDFName.of('AcroForm'),
      context.register(context.obj({ Fields: [ref], SigFlags: 3 })),
    );
  }
  return doc.save();
}
