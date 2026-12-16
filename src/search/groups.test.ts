import { describe, expect, it } from 'vitest';
import { KIND_ORDER, groupCandidates, valueKey, type Kind } from './groups';
import type { Candidate } from './run';

let nextId = 1;
const hit = (kind: Kind, text: string, checked = true): Candidate => ({
  id: nextId++,
  page: 0,
  boxes: [],
  text,
  before: '',
  after: '',
  kind,
  viaOcr: false,
  checked,
});

describe('valueKey', () => {
  it('nummers en codes: spaties, punten, streepjes en haakjes doen er niet toe', () => {
    for (const text of ['123 456 782', '1234.56.782', '123.456.782']) {
      expect(valueKey('bsn', text)).toBe(valueKey('bsn', '123456782'));
    }
    expect(valueKey('iban', 'NL91 ABNA 0417 1643 00')).toBe(valueKey('iban', 'nl91abna0417164300'));
    expect(valueKey('phone', '020-123 45 67')).toBe(valueKey('phone', '0201234567'));
    expect(valueKey('phone', '+31 (0)6 12345678')).toBe(valueKey('phone', '+31 0 6 12345678'));
    expect(valueKey('postcode', '1234 AB')).toBe(valueKey('postcode', '1234ab'));
    expect(valueKey('plate', 'AB-123-C')).toBe(valueKey('plate', 'AB123C'));
    expect(valueKey('document', 'XR1234567')).toBe(valueKey('document', 'xr1234567'));
    // Andere cijfers blijven anders.
    expect(valueKey('bsn', '123456782')).not.toBe(valueKey('bsn', '111222333'));
  });

  it('namen en adressen: hoofdletters, accenten en dubbele spaties doen er niet toe', () => {
    expect(valueKey('term', 'JANSEN')).toBe(valueKey('term', 'Jansen'));
    expect(valueKey('term', 'José  Jansen ')).toBe(valueKey('term', 'jose jansen'));
    expect(valueKey('email', 'Jan@Voorbeeld.NL')).toBe(valueKey('email', 'jan@voorbeeld.nl'));
    expect(valueKey('birthdate', '3 MEI 1990')).toBe(valueKey('birthdate', '3 mei 1990'));
  });

  it('bij tekst blijven streepjes en punten wel verschillend', () => {
    expect(valueKey('term', 'Jan-Willem')).not.toBe(valueKey('term', 'JanWillem'));
    expect(valueKey('birthdate', '3-5-1990')).not.toBe(valueKey('birthdate', '3.5.1990'));
  });
});

describe('groupCandidates', () => {
  it('niets gevonden: geen groepen', () => {
    expect(groupCandidates([])).toEqual([]);
  });

  it('per soort in de vaste volgorde, alleen soorten die er zijn', () => {
    const groups = groupCandidates([
      hit('postcode', '1234 AB'),
      hit('email', 'a@b.nl'),
      hit('term', 'Jansen'),
      hit('bsn', '123456782'),
    ]);
    expect(groups.map((group) => group.kind)).toEqual(['term', 'bsn', 'email', 'postcode']);
    expect(KIND_ORDER[0]).toBe('term');
  });

  it('per waarde in de volgorde waarin ze voor het eerst voorkomen, met alle plekken', () => {
    const a = hit('bsn', '123456782');
    const b = hit('bsn', '111222333');
    const c = hit('bsn', '123 456 782');
    const [bsn] = groupCandidates([a, b, c]);
    expect(bsn!.ids).toEqual([a.id, c.id, b.id]);
    expect(bsn!.values.map((value) => [value.text, value.ids])).toEqual([
      ['123456782', [a.id, c.id]],
      ['111222333', [b.id]],
    ]);
  });

  it('aan, uit of half: per soort en per waarde', () => {
    const groups = groupCandidates([
      hit('term', 'Jansen', true),
      hit('term', 'JANSEN', false),
      hit('term', 'Pieter', true),
      hit('email', 'a@b.nl', false),
      hit('bsn', '123456782', true),
    ]);
    const [term, bsn, email] = groups;
    expect(term!.state).toBe('mixed');
    expect(term!.values.map((value) => value.state)).toEqual(['mixed', 'on']);
    expect(bsn!.state).toBe('on');
    expect(email!.state).toBe('off');
  });
});
