import type { ImageFormat } from './types';

/**
 * Namen voor de uitvoer. GoFullPage geeft lange namen zoals
 * `screencapture-ad-nl-binnenland-…-2026-11-14-19_12_52.png`; daar wordt `ad-nl_2026-11-14` van.
 */

/** De datum uit een bestandsnaam (JJJJ-MM-DD, ook met _ of . of zonder teken), of `null`. */
export function dateFromName(name: string): string | null {
  const m = /(20\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?!\d)/.exec(name);
  if (!m) return null;
  const [, y, mo, d] = m;
  // Een datum die niet bestaat (31 februari) telt niet.
  const date = new Date(Number(y), Number(mo) - 1, Number(d));
  return date.getMonth() === Number(mo) - 1 ? `${y}-${mo}-${d}` : null;
}

/** Verboden tekens (Windows) worden een streepje; extensie en streepjes aan de randen vervallen. */
export function cleanBase(name: string): string {
  return (
    name
      .replace(/\.(png|jpe?g|webp)$/i, '')
      // eslint-disable-next-line no-control-regex -- stuurtekens moeten hier juist gevonden worden
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
      .replace(/^[-\s]+|[-\s]+$/g, '')
      .trim()
  );
}

/** Een korte naam voor de uitvoer, op basis van de naam van de screenshot. */
export function suggestName(name: string, fallback: string): string {
  let s = (name || fallback).replace(/\.[^.]+$/, '');
  if (/^screencapture-/i.test(s)) {
    s = s.replace(/^screencapture-/i, '').replace(/^www-/i, '');
    s = s.split('-').slice(0, 2).join('-') || fallback;
    const date = dateFromName(name);
    if (date) s += `_${date}`;
  }
  return cleanBase(s).slice(0, 60) || fallback;
}

/** De extensie en het MIME-type per formaat. */
export const FORMATS: Record<ImageFormat, { mime: string; extension: string }> = {
  png: { mime: 'image/png', extension: '.png' },
  jpeg: { mime: 'image/jpeg', extension: '.jpg' },
  webp: { mime: 'image/webp', extension: '.webp' },
  pdf: { mime: 'application/pdf', extension: '.pdf' },
};
