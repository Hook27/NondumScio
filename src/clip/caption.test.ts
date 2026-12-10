import { describe, expect, it } from 'vitest';
import {
  captionBlock,
  captionParts,
  longDate,
  madeStamp,
  SEPARATOR,
  wrapParts,
  type CaptionTexts,
} from './caption';

const TEXTS: CaptionTexts = {
  source: 'Bron: {value}',
  date: 'Datum: {value}',
  note: 'Notitie: {value}',
  file: 'Bestand: {value}',
  made: 'Samengesteld {value}',
  image: 'afbeelding {n} van {total}',
};

const MADE = new Date(2026, 11, 10, 21, 5);

describe('bronvermelding', () => {
  it('zet de onderdelen in vaste volgorde; lege velden vervallen', () => {
    const parts = captionParts(
      { url: ' https://ad.nl/a ', date: '2026-11-14', note: '', fileName: 'shot.png', made: MADE },
      TEXTS,
      'nl',
      0,
      1,
    );
    expect(parts).toEqual([
      'Bron: https://ad.nl/a',
      'Datum: 14 november 2026',
      'Bestand: shot.png',
      `Samengesteld ${madeStamp(MADE)}`,
    ]);
  });

  it('alleen het tijdstip van samenstellen, met het volgnummer bij meer afbeeldingen', () => {
    const parts = captionParts(
      { url: '', date: '', note: '', fileName: null, made: MADE },
      TEXTS,
      'nl',
      1,
      3,
    );
    expect(parts).toEqual([`Samengesteld ${madeStamp(MADE)} · afbeelding 2 van 3`]);
  });

  it('met notitie, en het volgnummer ook bij twee afbeeldingen', () => {
    const parts = captionParts(
      { url: '', date: '', note: ' dossier 12 ', fileName: null, made: MADE },
      TEXTS,
      'nl',
      0,
      2,
    );
    expect(parts).toEqual([
      'Notitie: dossier 12',
      `Samengesteld ${madeStamp(MADE)} · afbeelding 1 van 2`,
    ]);
  });

  it('tijdstip met tijdzone', () => {
    expect(madeStamp(MADE)).toMatch(/^2026-12-10 21:05 \(UTC[+-]\d{2}:\d{2}\)$/);
  });

  it('de datum voluit in de taal van de app', () => {
    expect(longDate('2026-11-14', 'nl')).toBe('14 november 2026');
    expect(longDate('2026-11-14', 'en')).toBe('November 14, 2026');
    expect(longDate('2026-02-31', 'nl')).toBeNull();
    expect(longDate('', 'nl')).toBeNull();
  });
});

describe('regels verdelen', () => {
  // Elk teken 1 breed; een regel mag 30 tekens zijn.
  const fits = (s: string) => s.length <= 30;

  it('onderdelen naast elkaar zolang het past', () => {
    expect(wrapParts(['Bron: a', 'Datum: b'], fits)).toEqual([`Bron: a${SEPARATOR}Datum: b`]);
  });

  it('een volgende regel als het niet meer past', () => {
    // Bron + Datum = 40 tekens (te breed voor 36); Datum + Notitie = 34 (past).
    const fits36 = (s: string) => s.length <= 36;
    const lines = wrapParts(['Bron: aaaaaaaaaa', 'Datum: bbbbbbbbbb', 'Notitie: c'], fits36);
    expect(lines).toEqual(['Bron: aaaaaaaaaa', `Datum: bbbbbbbbbb${SEPARATOR}Notitie: c`]);
  });

  it('een te lang onderdeel breekt op woorden, een te lang woord op tekens', () => {
    const lines = wrapParts(
      ['Notitie: een heel lange notitie over het artikel', `Bron: ${'x'.repeat(50)}`],
      fits,
    );
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(30);
    expect(lines.join('')).toContain('x'.repeat(24));
    expect(lines[0]).toBe('Notitie: een heel lange');
  });

  it('het blok: lettergrootte groeit mee met de breedte, hoogte met het aantal regels', () => {
    const measure = (text: string) => text.length * 10;
    const small = captionBlock(1000, 32, ['Samengesteld nu'], measure);
    expect(small.fs).toBe(13);
    const big = captionBlock(6000, 32, ['Samengesteld nu'], measure);
    expect(big.fs).toBe(30);
    expect(big.font).toContain('30px');
    const two = captionBlock(1000, 32, ['a'.repeat(60), 'b'.repeat(60)], measure);
    expect(two.lines).toHaveLength(2);
    expect(two.h).toBeGreaterThan(small.h);
  });
});
