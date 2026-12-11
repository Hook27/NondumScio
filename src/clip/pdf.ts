import { imagesToPdf } from '../pdf/images';

/**
 * De afbeeldingen van Webpagina knippen als één PDF om te printen: een A4-pagina per afbeelding,
 * staand of liggend naar de afbeelding, met de afbeelding zo groot mogelijk in het midden (de witte
 * rand zit al in de afbeelding zelf). Gebruikt dezelfde omzetting als Omzetten → Afbeeldingen → PDF.
 */
export function pagesToPdf(pngs: readonly Uint8Array[], title: string): Promise<Uint8Array> {
  return imagesToPdf(
    pngs.map((bytes) => ({ bytes, type: 'png' as const })),
    { pageSize: 'a4', margin: 'none', title },
  );
}

/** De titel van de PDF: de URL uit de bronvermelding, anders de naam van de screenshot. */
export function pdfTitle(url: string, fileName: string): string {
  return url.trim() || fileName;
}
