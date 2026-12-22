import type { PDFDocumentProxy } from 'pdfjs-dist';

/**
 * Waarom je bij het opslaan van een PDF iets kwijtraakt, zodat we dat vooraf kunnen vragen (zie
 * `components/useUnlock.tsx`). Minstens één van de twee is waar.
 */
export type Protection = {
  /**
   * De PDF gaat zonder wachtwoord open, maar de maker heeft wijzigen (of afdrukken, kopiëren…)
   * uitgezet. Opslaan kan dan alleen zonder die beveiliging (zie `unlock.ts`).
   */
  locked: boolean;
  /** Er staat een digitale handtekening in; die is na het opslaan niet meer geldig. */
  signed: boolean;
};

/** Wat er van een geopende PDF nodig is. */
type ProtectionSource = Pick<PDFDocumentProxy, 'getMetadata' | 'getSignatures'>;

/**
 * Leest of een geopende PDF beveiligd of ondertekend is; `null` bij een gewone PDF. Kan iets niet
 * gelezen worden, dan telt het als niet aanwezig: een beveiliging meldt het opslaan dan zelf
 * (`encrypted`).
 */
export async function readProtection(pdf: ProtectionSource): Promise<Protection | null> {
  const [locked, signed] = await Promise.all([isLocked(pdf), isSigned(pdf)]);
  return locked || signed ? { locked, signed } : null;
}

async function isLocked(pdf: ProtectionSource): Promise<boolean> {
  try {
    const { info } = await pdf.getMetadata();
    return Boolean((info as { EncryptFilterName?: string | null }).EncryptFilterName);
  } catch {
    return false;
  }
}

async function isSigned(pdf: ProtectionSource): Promise<boolean> {
  try {
    // Niet `IsSignaturesPresent` uit de documentgegevens: die is ook waar bij een leeg veld.
    return ((await pdf.getSignatures()) ?? []).length > 0;
  } catch {
    return false;
  }
}
