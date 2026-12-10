/**
 * De bronvermelding onder de afbeelding, zoals in pagina-knipper.html: de onderdelen (bron, datum,
 * notitie, bestand, samengesteld) naast elkaar, gescheiden door een punt, en pas naar een volgende
 * regel als de breedte op is. Te lange onderdelen breken op woorden, en een te lang woord (zoals
 * een URL) op tekens. Zonder weergave: de breedte van een tekst komt uit `measure`.
 */

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Meet hoe breed een tekst is in het lettertype van de bronvermelding (in pixels). */
export type Measure = (text: string, font: string) => number;

/** Een kant-en-klaar blok: lettergrootte, lettertype, de regels en de totale hoogte. */
export type CaptionBlock = { fs: number; font: string; lines: string[]; h: number };

/** Wat er in de bronvermelding kan staan; lege velden vervallen. */
export type CaptionInput = {
  url: string;
  /** JJJJ-MM-DD, of leeg. */
  date: string;
  note: string;
  /** De naam van de screenshot, of null als die er niet bij hoeft. */
  fileName: string | null;
  /** Wanneer de afbeelding is samengesteld. */
  made: Date;
};

/** De woorden van de bronvermelding, in de taal van de app. */
export type CaptionTexts = {
  source: string;
  date: string;
  note: string;
  file: string;
  made: string;
  image: string;
};

export const SEPARATOR = '   ·   ';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** "2026-12-10 21:05 (UTC+01:00)": de tijd van samenstellen met de tijdzone erbij. */
export function madeStamp(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const zone = `${pad2(Math.floor(Math.abs(off) / 60))}:${pad2(Math.abs(off) % 60)}`;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())} (UTC${sign}${zone})`;
}

/** Een datum (JJJJ-MM-DD) voluit in de taal van de app, of null als hij niet klopt. */
export function longDate(value: string, language: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (date.getMonth() !== Number(m[2]) - 1) return null;
  return date.toLocaleDateString(language, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** De onderdelen van de bronvermelding voor afbeelding `index` van `count`. */
export function captionParts(
  input: CaptionInput,
  texts: CaptionTexts,
  language: string,
  index: number,
  count: number,
): string[] {
  const parts: string[] = [];
  const fill = (template: string, values: Record<string, string | number>) =>
    template.replace(/\{(\w+)\}/g, (match, key: string) =>
      key in values ? String(values[key]) : match,
    );
  const url = input.url.trim();
  const note = input.note.trim();
  if (url) parts.push(fill(texts.source, { value: url }));
  const date = longDate(input.date, language);
  if (date) parts.push(fill(texts.date, { value: date }));
  if (note) parts.push(fill(texts.note, { value: note }));
  if (input.fileName) parts.push(fill(texts.file, { value: input.fileName }));
  let made = fill(texts.made, { value: madeStamp(input.made) });
  if (count > 1) made += ` · ${fill(texts.image, { n: index + 1, total: count })}`;
  parts.push(made);
  return parts;
}

/** Verdeelt de onderdelen over regels; `fits` zegt of een regel nog past. */
export function wrapParts(parts: readonly string[], fits: (s: string) => boolean): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const part of parts) {
    if (!cur) {
      if (fits(part)) {
        cur = part;
        continue;
      }
    } else if (fits(cur + SEPARATOR + part)) {
      cur += SEPARATOR + part;
      continue;
    } else {
      lines.push(cur);
      cur = '';
      if (fits(part)) {
        cur = part;
        continue;
      }
    }
    // Te lang voor een regel: op woorden afbreken, en een te lang woord op tekens.
    for (const word of part.split(' ')) {
      const attempt = cur ? `${cur} ${word}` : word;
      if (fits(attempt)) {
        cur = attempt;
        continue;
      }
      if (cur) lines.push(cur);
      cur = word;
      while (!fits(cur) && cur.length > 1) {
        let k = cur.length;
        while (k > 1 && !fits(cur.slice(0, k))) k--;
        lines.push(cur.slice(0, k));
        cur = cur.slice(k);
      }
    }
    lines.push(cur);
    cur = '';
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Het blok voor een afbeelding van `w` breed met witte rand `margin`: de lettergrootte schaalt mee
 * met de breedte (13 tot 30 px), in een vaste-breedteletter.
 */
export function captionBlock(
  w: number,
  margin: number,
  parts: readonly string[],
  measure: Measure,
): CaptionBlock {
  const fs = Math.round(clamp(w / 120, 13, 30));
  const font = `${fs}px Consolas, 'Cascadia Mono', monospace`;
  const maxW = w - 2 * Math.max(margin, 12);
  const lines = wrapParts(parts, (s) => measure(s, font) <= maxW);
  return { fs, font, lines, h: Math.ceil(fs * 1.2 + lines.length * fs * 1.45) };
}
