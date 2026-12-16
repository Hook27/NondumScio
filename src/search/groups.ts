import { PATTERN_IDS } from './patterns';
import type { Candidate } from './run';

/**
 * De treffers per soort (een zoekterm of een patroon) en per waarde, om ze in één keer aan of uit
 * te vinken. Dezelfde waarde in een andere schrijfwijze telt als één: "123 456 782" en "123456782"
 * zijn hetzelfde BSN, "Jansen" en "JANSEN" dezelfde naam.
 */

export type Kind = Candidate['kind'];

/** De volgorde: eerst de zoektermen, dan de patronen zoals in de bediening. */
export const KIND_ORDER: readonly Kind[] = ['term', ...PATTERN_IDS];

/** Aangevinkt: alles, niets of een deel. */
export type CheckState = 'on' | 'off' | 'mixed';

export type ValueGroup = {
  /** Wat bij deze waarde hoort, ongeacht de schrijfwijze (zie `valueKey`). */
  key: string;
  /** De waarde zoals hij de eerste keer in de tekst stond. */
  text: string;
  ids: number[];
  state: CheckState;
};

export type KindGroup = { kind: Kind; ids: number[]; values: ValueGroup[]; state: CheckState };

/** Soorten waarbij spaties, punten, streepjes en haakjes er niet toe doen (nummers en codes). */
const CODES = new Set<Kind>(['bsn', 'iban', 'phone', 'postcode', 'document', 'plate']);

/**
 * Een waarde zonder het verschil in schrijfwijze: geen accenten, kleine letters, witruimte als één
 * spatie; bij nummers en codes ook zonder spaties, punten, streepjes, schuine strepen en haakjes.
 */
export function valueKey(kind: Kind, text: string): string {
  const plain = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return CODES.has(kind) ? plain.replace(/[\s./()-]/g, '') : plain;
}

function stateOf(items: readonly Candidate[]): CheckState {
  const checked = items.filter((item) => item.checked).length;
  return checked === 0 ? 'off' : checked === items.length ? 'on' : 'mixed';
}

/**
 * Groepeert de treffers: per soort in de vaste volgorde (alleen soorten die er zijn), en daarbinnen
 * per waarde in de volgorde waarin ze voor het eerst voorkomen.
 */
export function groupCandidates(candidates: readonly Candidate[]): KindGroup[] {
  const byKind = new Map<Kind, Map<string, Candidate[]>>();
  for (const candidate of candidates) {
    const values = byKind.get(candidate.kind) ?? new Map<string, Candidate[]>();
    byKind.set(candidate.kind, values);
    const key = valueKey(candidate.kind, candidate.text);
    values.set(key, [...(values.get(key) ?? []), candidate]);
  }
  return KIND_ORDER.flatMap((kind) => {
    const values = byKind.get(kind);
    if (!values) return [];
    const items = [...values.values()].flat();
    return [
      {
        kind,
        ids: items.map((item) => item.id),
        state: stateOf(items),
        values: [...values.entries()].map(([key, group]) => ({
          key,
          text: group[0]!.text,
          ids: group.map((item) => item.id),
          state: stateOf(group),
        })),
      },
    ];
  });
}
