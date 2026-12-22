/**
 * Haalt de beveiliging van een PDF die zonder wachtwoord opengaat, met qpdf (zie `qpdf.ts`). Pas
 * geladen als het nodig is: het programma is 1,3 MB.
 *
 * In een eigen worker per bestand: de pagina blijft reageren, Stoppen werkt meteen (qpdf zelf kan
 * niet halverwege stoppen, de worker wel), en al het geheugen komt daarna weer vrij.
 *
 * `bytes` gaat zonder kopie naar de worker en is daarna leeg. Lukt het niet, dan een fout; bij
 * afbreken is dat de reden van het signaal.
 */
export async function unlockPdf(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./unlock.worker.ts', import.meta.url), { type: 'module' });
  let stop = () => {};
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      stop = () => reject(signal!.reason);
      signal?.addEventListener('abort', stop);
      const failed = () => reject(new Error('De beveiliging kon niet worden verwijderd'));
      worker.onmessage = (event: MessageEvent<Uint8Array | null>) =>
        event.data ? resolve(event.data) : failed();
      // De worker kon niet starten (bijvoorbeeld na een nieuwe versie) of kreeg geen geheugen meer.
      worker.onerror = failed;
      worker.onmessageerror = failed;
      worker.postMessage(bytes, [bytes.buffer]);
    });
  } finally {
    signal?.removeEventListener('abort', stop);
    worker.terminate();
  }
}
