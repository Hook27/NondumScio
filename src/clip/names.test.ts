import { describe, expect, it } from 'vitest';
import { cleanBase, dateFromName, suggestName } from './names';

describe('namen', () => {
  it('leest de datum uit een GoFullPage-naam', () => {
    expect(dateFromName('screencapture-ad-nl-binnenland-2026-11-14-19_12_52.png')).toBe(
      '2026-11-14',
    );
    expect(dateFromName('scan_20261203.png')).toBe('2026-12-03');
    expect(dateFromName('2026-02-31.png')).toBeNull();
    expect(dateFromName('geen-datum.png')).toBeNull();
  });

  it('maakt een korte naam van een GoFullPage-naam', () => {
    expect(
      suggestName('screencapture-www-ad-nl-binnenland-iets-2026-11-14-19_12_52.png', 'pagina'),
    ).toBe('ad-nl_2026-11-14');
    expect(suggestName('Mijn screenshot.png', 'pagina')).toBe('Mijn screenshot');
    expect(suggestName('', 'pagina')).toBe('pagina');
  });

  it('haalt verboden tekens en de extensie weg', () => {
    expect(cleanBase('a/b:c*.jpg')).toBe('a-b-c');
    expect(cleanBase('--naam--')).toBe('naam');
  });
});
