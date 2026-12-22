import type { PDFDocumentProxy } from 'pdfjs-dist';

/**
 * De beveiliging van een PDF die zonder wachtwoord opengaat: de maker heeft wijzigen (of afdrukken,
 * kopiëren…) uitgezet. Opslaan kan dan alleen zonder die beveiliging (zie `unlock.ts`).
 */
export type Protection = {
  /** Er staat een digitale handtekening in; die is na het opslaan niet meer geldig. */
  signed: boolean;
};

/** Wat er van een geopende PDF nodig is. */
type ProtectionSource = Pick<PDFDocumentProxy, 'getMetadata' | 'getSignatures'>;

/**
 * Leest of een geopende PDF beveiligd is; `null` als dat niet zo is. Kan het niet gelezen worden,
 * dan ook `null`: het opslaan meldt het dan zelf (`encrypted`).
 */
export async function readProtection(pdf: ProtectionSource): Promise<Protection | null> {
  try {
    const { info } = await pdf.getMetadata();
    if (!(info as { EncryptFilterName?: string | null }).EncryptFilterName) return null;
  } catch {
    return null;
  }
  try {
    // Niet `IsSignaturesPresent` uit de documentgegevens: die is ook waar bij een leeg veld.
    return { signed: ((await pdf.getSignatures()) ?? []).length > 0 };
  } catch {
    return { signed: false };
  }
}
