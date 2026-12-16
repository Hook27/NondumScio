import { foldChars, foldTerm } from './fold';

/**
 * Zoeken in de tekst van een pagina: letterlijke termen en een paar vaste patronen. Een eigen
 * reguliere expressie kan niet; die kan de pagina laten vastlopen en is lastig te begrijpen.
 */

export type PatternId =
  'bsn' | 'email' | 'phone' | 'iban' | 'birthdate' | 'document' | 'plate' | 'postcode';

/** De volgorde in de bediening: wat iemand het meest aanwijst eerst, de postcode als laatste. */
export const PATTERN_IDS: readonly PatternId[] = [
  'bsn',
  'email',
  'phone',
  'iban',
  'birthdate',
  'document',
  'plate',
  'postcode',
];

export type SearchSpec = {
  /** Letterlijke termen; hoofdletters en accenten maken niet uit. */
  terms: readonly string[];
  patterns: readonly PatternId[];
  /** Een term telt alleen als hij niet in een langer woord zit ("Jan" niet in "Janssen"). */
  wholeWords: boolean;
};

/** Een plek in de tekens van een pagina: van `start` tot (niet tot en met) `end`. */
export type Hit = { start: number; end: number; kind: 'term' | PatternId };

/**
 * Een patroon; `accept` keurt een gevonden stuk achteraf goed (en geeft zijn lengte) of af (0).
 * Met `group` is alleen die groep van het gevonden stuk de treffer (de rest is context, zoals het
 * woord "geboren" voor een datum).
 */
type Pattern = {
  source: string;
  flags: string;
  accept?: (found: string) => number;
  group?: number;
};

/** De maanden voluit en kort, in het Nederlands en het Engels (accenten zijn al weg). */
const MONTH =
  String.raw`(?:januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december` +
  String.raw`|january|february|march|may|june|july|august|october` +
  String.raw`|jan|feb|mrt|mar|apr|jun|jul|aug|sept|sep|okt|oct|nov|dec)\.?(?!\p{L})`;

/** Een datum: 12-03-1985, 12/03/85, 12.03.1985, 1985-03-12, 12 maart 1985 of March 12, 1985. */
const DATE =
  String.raw`(?:\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2})|\d{4}-\d{2}-\d{2}` +
  String.raw`|\d{1,2} ${MONTH} \d{4}|${MONTH} \d{1,2},? \d{4})(?![\p{N}])`;

/** De Nederlandse kentekens (sidecodes 1 tot en met 14), met streepjes. */
const PLATE = [
  'LL-DD-DD',
  'DD-DD-LL',
  'DD-LL-DD',
  'LL-DD-LL',
  'LL-LL-DD',
  'DD-LL-LL',
  'DD-LLL-D',
  'D-LLL-DD',
  'LL-DDD-L',
  'L-DDD-LL',
  'LLL-DD-L',
  'L-DD-LLL',
  'D-LL-DDD',
  'DDD-LL-D',
]
  .map((code) => code.replace(/L/g, '[A-Z]').replace(/D/g, String.raw`\d`))
  .join('|');

const PATTERNS: Record<PatternId, Pattern> = {
  bsn: {
    // Negen cijfers, ook als 1234.56.782, 123.456.782 of 123 456 782; niet midden in een getal.
    source:
      String.raw`(?<![\p{L}\p{N}]|\p{N}[.,])` +
      String.raw`(?:\d{9}|\d{4}\.\d{2}\.\d{3}|\d{3}\.\d{3}\.\d{3}|\d{3} \d{3} \d{3}|\d{4} \d{2} \d{3})` +
      String.raw`(?![\p{L}\p{N}]|[.,]\p{N})`,
    flags: 'gu',
    accept: (found) => (elevenProof(found) ? found.length : 0),
  },
  email: {
    source: String.raw`(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}`,
    flags: 'g',
  },
  iban: {
    source: String.raw`(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![A-Za-z0-9])`,
    flags: 'gi',
    accept: ibanLength,
  },
  phone: {
    // Nederlands (06 12345678, 020-1234567, +31 6 …) en internationaal (+49 …).
    source:
      String.raw`(?<![\dA-Za-z+])(?:(?:\+|00)31[\s-]?(?:\(0\))?[\s-]?[1-9](?:[\s-]?\d){8}|0[1-9](?:[\s-]?\d){8}` +
      String.raw`|\+(?!31)[1-9]\d{0,2}(?:[\s-]?\d){6,11})(?!\d)`,
    flags: 'g',
    accept: (found) => (/^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}/.test(found) ? 0 : found.length),
  },
  postcode: {
    // Hoofdletters verplicht: anders is "2019 en" een postcode.
    source: String.raw`(?<![A-Za-z0-9])[1-9]\d{3} ?[A-Z]{2}(?![A-Za-z0-9])`,
    flags: 'g',
    accept: (found) => (/(SA|SD|SS)$/.test(found) ? 0 : found.length),
  },
  birthdate: {
    // Alleen een datum vlak na "geboren", "geboortedatum", "geb.", "born", "date of birth" of
    // "DOB" (hoogstens 40 tekens ertussen, zonder cijfers): zo komt niet elke briefdatum mee.
    source:
      String.raw`(?<!\p{L})(?:geboortedatum|geboren|geb\.|date of birth|birth ?date|born|dob)(?!\p{L})` +
      String.raw`\D{0,40}?(${DATE})`,
    flags: 'giu',
    group: 1,
    accept: (found) => (possibleDate(found) ? found.length : 0),
  },
  document: {
    // Een Nederlands paspoort of ID-kaart: twee letters, zes letters of cijfers, een cijfer;
    // geen letter O. Met minstens twee cijfers, anders is het eerder een woord.
    source: String.raw`(?<![\p{L}\p{N}])[A-NP-Z]{2}[A-NP-Z0-9]{6}\d(?![\p{L}\p{N}])`,
    flags: 'gu',
    accept: (found) => ((found.match(/\d/g)?.length ?? 0) >= 2 ? found.length : 0),
  },
  plate: {
    // Hoofdletters en streepjes verplicht: zonder streepjes zijn er te veel andere codes.
    source: String.raw`(?<![\p{L}\p{N}-])(?:${PLATE})(?![\p{L}\p{N}]|-[\p{L}\p{N}])`,
    flags: 'gu',
  },
};

/**
 * De 11-proef van een BSN: 9·c1 + 8·c2 + … + 2·c8 − c9 is deelbaar door 11. Negen nullen tellen
 * niet. Ongeveer 1 op de 11 willekeurige nummers van negen cijfers doorstaat de proef ook.
 */
export function elevenProof(found: string): boolean {
  const digits = found.replace(/\D/g, '');
  if (digits.length !== 9 || /^0+$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i += 1) sum += (9 - i) * Number(digits[i]);
  sum -= Number(digits[8]);
  return sum % 11 === 0;
}

/** Het hoogste dagnummer per maand (februari 29: het jaar telt niet mee). */
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Of een datum in cijfers kan bestaan (maand 1–12, een dag die in die maand bestaat); met een maandnaam altijd. */
function possibleDate(found: string): boolean {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(found);
  const numeric = iso
    ? [iso[3], iso[2]]
    : /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}$/.exec(found)?.slice(1, 3);
  if (!numeric) return true;
  const [day, month] = numeric.map(Number) as [number, number];
  return month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month - 1]!;
}

/** De rest van het IBAN-controlegetal (mod 97) van een rekeningnummer zonder spaties. */
function ibanRemainder(compact: string): number {
  const moved = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of moved) {
    const value = /\d/.test(char) ? char : String(char.toUpperCase().charCodeAt(0) - 55);
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder;
}

/**
 * Hoeveel van het gevonden stuk een geldig IBAN is: het hele stuk, of zonder de woorden erachter
 * (het patroon neemt soms een stukje van de volgende woorden mee). 0 als het geen IBAN is.
 */
function ibanLength(found: string): number {
  const ends = [found.length];
  for (let i = found.length - 1; i > 0; i -= 1) if (found[i] === ' ') ends.push(i);
  for (const end of ends) {
    const compact = found.slice(0, end).replace(/ /g, '');
    if (compact.length >= 15 && compact.length <= 34 && ibanRemainder(compact) === 1) return end;
  }
  return 0;
}

/** De zoektermen uit een tekstveld: één per regel, zonder lege regels of dubbelen. */
export function parseTerms(input: string): string[] {
  const terms = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => foldTerm(line) !== '');
  return [...new Set(terms)];
}

const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** De zoekopdracht als reguliere expressie, met dezelfde behandeling van accenten als de tekst. */
function termRegExp(term: string, wholeWords: boolean): RegExp | null {
  const folded = foldTerm(term);
  if (folded === '') return null;
  const body = escapeRegExp(folded);
  return wholeWords
    ? new RegExp(String.raw`(?<![\p{L}\p{N}])${body}(?![\p{L}\p{N}])`, 'giu')
    : new RegExp(body, 'giu');
}

/** Alle plekken waar een term of patroon voorkomt; overlappende plekken zijn samengevoegd. */
export function findHits(chars: readonly string[], spec: SearchSpec): Hit[] {
  const folded = foldChars(chars);
  const found: Hit[] = [];
  const add = (from: number, length: number, kind: Hit['kind']) => {
    const start = folded.origin[from];
    const last = folded.origin[from + length - 1];
    if (length > 0 && start !== undefined && last !== undefined) {
      found.push({ start, end: last + 1, kind });
    }
  };
  const scan = (
    regexp: RegExp,
    kind: Hit['kind'],
    accept?: (found: string) => number,
    group?: number,
  ) => {
    for (let match = regexp.exec(folded.text); match; match = regexp.exec(folded.text)) {
      // Met een groep is alleen dat deel de treffer (zie `Pattern`).
      const span = group === undefined ? undefined : match.indices?.[group];
      const from = span ? span[0] : match.index;
      const text = span ? match[group!]! : match[0];
      const length = accept ? accept(text) : text.length;
      add(from, length, kind);
      // Is het stuk afgekeurd, dan kan er vanaf de volgende plek nog iets anders beginnen.
      regexp.lastIndex = length > 0 ? from + length : match.index + 1;
    }
  };

  for (const term of spec.terms) {
    const regexp = termRegExp(term, spec.wholeWords);
    if (regexp) scan(regexp, 'term');
  }
  for (const id of spec.patterns) {
    const pattern = PATTERNS[id];
    // Met een groep ook de plekken van de groepen (vlag d).
    const flags = pattern.group === undefined ? pattern.flags : `${pattern.flags}d`;
    scan(new RegExp(pattern.source, flags), id, pattern.accept, pattern.group);
  }

  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Hit[] = [];
  for (const hit of found) {
    const last = merged[merged.length - 1];
    if (last && hit.start < last.end) last.end = Math.max(last.end, hit.end);
    else merged.push({ ...hit });
  }
  return merged;
}
