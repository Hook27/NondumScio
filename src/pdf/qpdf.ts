import createModule from '@neslinesli93/qpdf-wasm';

/**
 * qpdf (Apache-2.0), vertaald naar WebAssembly: haalt de beveiliging van een PDF die zonder
 * wachtwoord opengaat. pdf-lib, dat onze bestanden schrijft, kan een beveiligd bestand niet lezen.
 * In de browser draait dit in een worker (zie `unlock.worker.ts`); de tests gebruiken het in Node.
 */

/** Het stukje van het bestandssysteem van qpdf dat we gebruiken (de typen van het pakket missen het). */
type QpdfFiles = {
  writeFile: (path: string, bytes: Uint8Array) => void;
  readFile: (path: string) => Uint8Array;
  unlink: (path: string) => void;
};

const INPUT = '/in.pdf';
const OUTPUT = '/uit.pdf';

/** 0: gelukt; 3: gelukt met waarschuwingen (zoals een herstelde inhoudsopgave). Al het andere: mislukt. */
const DONE = [0, 3];

/**
 * Draait qpdf op één bestand, met `options` (zoals op de opdrachtregel). `wasmUrl` wijst naar het
 * programma zelf; in Node vindt het pakket dat zonder opgave. Geeft een fout als het niet lukt.
 * `bytes` is daarna leeg (behalve in een oudere browser die dat niet kan).
 */
export async function runQpdf(
  bytes: Uint8Array,
  options: readonly string[],
  wasmUrl?: string,
): Promise<Uint8Array> {
  const qpdf = await createModule(
    (wasmUrl ? { locateFile: () => wasmUrl } : {}) as Parameters<typeof createModule>[0],
  );
  const files = qpdf.FS as unknown as QpdfFiles;
  files.writeFile(INPUT, bytes);
  // qpdf heeft nu zijn eigen kopie: het geheugen van het origineel meteen vrijgeven.
  (bytes.buffer as Transferable & { transfer?: (length: number) => void }).transfer?.(0);
  const code = qpdf.callMain([...options, INPUT, OUTPUT]);
  if (!DONE.includes(code)) throw new Error(`qpdf stopte met code ${code}`);
  // En de kopie, vóór het resultaat eruit komt: bij grote bestanden scheelt dat veel geheugen.
  files.unlink(INPUT);
  return files.readFile(OUTPUT);
}

/**
 * Dezelfde PDF zonder beveiliging. Alleen voor een bestand dat zonder wachtwoord opengaat; met een
 * wachtwoord op het openen weigert qpdf en komt er een fout. Een handtekening blijft staan (we
 * gebruiken bewust geen `--remove-restrictions`), maar is daarna niet meer geldig.
 *
 * `preserve`: afbeeldingen en andere inhoud blijven gecomprimeerd (of niet) zoals ze waren. Anders
 * comprimeert qpdf wat dat nog niet was; bij 100 MB aan losse beeldpunten kostte dat 19 s, nu 3 s.
 */
export function decryptPdf(bytes: Uint8Array, wasmUrl?: string): Promise<Uint8Array> {
  return runQpdf(bytes, ['--decrypt', '--stream-data=preserve'], wasmUrl);
}
