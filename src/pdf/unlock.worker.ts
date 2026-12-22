import wasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';
import { decryptPdf } from './qpdf';

/**
 * De worker van `unlock.ts`: krijgt de bytes van één beveiligde PDF en stuurt de bytes zonder
 * beveiliging terug, of `null` als het niet lukt. Beide kanten op zonder kopie (transfer).
 */
self.onmessage = async (event: MessageEvent<Uint8Array>) => {
  let result: Uint8Array | null = null;
  try {
    result = await decryptPdf(event.data, wasmUrl);
  } catch {
    // De melding staat bij de aanroeper; hier volstaat dat het niet lukte.
  }
  self.postMessage(result, { transfer: result ? [result.buffer] : [] });
};
