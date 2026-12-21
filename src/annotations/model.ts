import { penBounds, type PenPoint } from './pen';

/**
 * Annotaties: tekst, markeringen en vormen die je op een pagina zet. Ze horen bij een
 * pagina van het pagina-plan (`page` is `PageItem.key`) en bewegen dus mee als die pagina
 * verplaatst of gedraaid wordt. Opgeslagen worden ze in de pagina zelf getekend.
 *
 * Alle plaatsen en maten zijn in punten (1 punt = 1/72 inch), gemeten op de pagina zoals die
 * er zonder extra draaiing uitziet ("basisstand": met de draaiing die de pagina in het origineel
 * al heeft), met de oorsprong linksboven en y naar beneden. Zo blijft een annotatie op dezelfde
 * plek van de inhoud staan, ook als je de pagina daarna draait.
 */

export type Tool = 'select' | 'text' | 'highlight' | 'rect' | 'line' | 'pen' | 'marker' | 'redact';

export type TextAnnotation = {
  id: number;
  page: number;
  kind: 'text';
  /** Linksboven van het tekstvak. */
  x: number;
  y: number;
  text: string;
  /** Lettergrootte in punten. */
  size: number;
  color: string;
};

/**
 * Een vlak: een markering (doorzichtig), een rechthoek (alleen de rand) of een redactievak. Een
 * redactievak is geen tekening maar een opdracht: bij het opslaan wordt de pagina een afbeelding
 * en wordt dit gebied er zwart in gezet, zodat wat eronder stond niet meer in het bestand zit.
 */
export type BoxAnnotation = {
  id: number;
  page: number;
  kind: 'highlight' | 'rect' | 'redact';
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  /** Dikte van de rand in punten (alleen bij `rect`). */
  strokeWidth: number;
};

export type LineAnnotation = {
  id: number;
  page: number;
  kind: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  strokeWidth: number;
};

/**
 * Een streep uit de vrije hand: de punten waar de pen langs ging, in volgorde. Getekend als
 * vloeiende lijn door die punten (zie `penCurve`), met ronde hoeken en uiteinden. Een `pen` is
 * dekkend; een `marker` (markeerstift) is breed en doorzichtig, net als een markering. Met een
 * stylus heeft elk punt van de pen ook een druk, en wisselt de dikte (zie `penOutline`).
 */
export type PenAnnotation = {
  id: number;
  page: number;
  kind: 'pen' | 'marker';
  points: PenPoint[];
  color: string;
  strokeWidth: number;
};

export type Annotation = TextAnnotation | BoxAnnotation | LineAnnotation | PenAnnotation;

/** Of dit gereedschap (of deze soort) een streep uit de vrije hand is: pen of markeerstift. */
export function isStrokeKind(kind: Tool): kind is PenAnnotation['kind'] {
  return kind === 'pen' || kind === 'marker';
}

/** Of deze annotatie een streep uit de vrije hand is: van de pen of van de markeerstift. */
export function isStroke(annotation: Annotation): annotation is PenAnnotation {
  return isStrokeKind(annotation.kind);
}

/** De kleuren om uit te kiezen; de naam (voor de vertaling) en de kleur zelf. */
export const COLORS = [
  { id: 'black', value: '#111827' },
  { id: 'red', value: '#d92d20' },
  { id: 'blue', value: '#2c56c9' },
  { id: 'green', value: '#1a7f37' },
  { id: 'yellow', value: '#ffd60a' },
  { id: 'pink', value: '#ff5fa2' },
] as const;

export type ColorId = (typeof COLORS)[number]['id'];

/** Standaardkleur per gereedschap. */
export const DEFAULT_COLOR: Record<Exclude<Tool, 'select'>, string> = {
  text: '#111827',
  highlight: '#ffd60a',
  rect: '#d92d20',
  line: '#d92d20',
  pen: '#d92d20',
  marker: '#ffd60a',
  redact: '#000000',
};

export const TEXT_SIZES = [10, 12, 14, 18, 24, 36] as const;
export const STROKE_WIDTHS = [1, 2, 4, 6] as const;
export const DEFAULT_TEXT_SIZE = 14;
export const DEFAULT_STROKE_WIDTH = 2;

/** De markeerstift is veel breder: een gewone tekstregel is ongeveer 12 punten hoog. */
export const MARKER_WIDTHS = [8, 12, 16, 24] as const;
export const DEFAULT_MARKER_WIDTH = 12;

/** Een markering en de markeerstift zijn doorzichtig, zodat de tekst eronder leesbaar blijft. */
export const HIGHLIGHT_OPACITY = 0.4;

/** Een regel tekst is zo veel keer de lettergrootte hoog. */
export const LINE_HEIGHT = 1.2;

/** De basislijn van de tekst ligt zo ver (in lettergroottes) onder de bovenkant van de regel. */
export const BASELINE = (LINE_HEIGHT - (0.905 + 0.212)) / 2 + 0.905;

/** Het kleinste vak of de kortste lijn dat getekend wordt (in punten): een klik is geen tekening. */
export const MIN_DRAW = 4;

/** Het standaardformaat van een vak dat met het toetsenbord wordt geplaatst. */
export const KEYBOARD_BOX = { width: 140, height: 28 };

/** Alleen de redactievakken uit een lijst annotaties. */
export function redactionsOf(annotations: readonly Annotation[]): BoxAnnotation[] {
  return annotations.filter(
    (annotation): annotation is BoxAnnotation => annotation.kind === 'redact',
  );
}

/** Of er voor de pagina's van het plan redactievakken zijn (vakken van andere pagina's tellen niet). */
export function hasRedactions(
  pages: readonly { key: number }[],
  annotations: readonly Annotation[],
): boolean {
  return pages.some((page) =>
    annotations.some((annotation) => annotation.page === page.key && annotation.kind === 'redact'),
  );
}

/**
 * Alles per pagina gegroepeerd, in dezelfde volgorde als `annotationsOf` (voor veel pagina's
 * tegelijk: één keer door de lijst in plaats van één keer per pagina).
 */
export function groupByPage<T extends { page: number }>(items: readonly T[]): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const item of items) {
    const group = groups.get(item.page);
    if (group) group.push(item);
    else groups.set(item.page, [item]);
  }
  return groups;
}

/** Annotaties van één pagina, in de volgorde waarin ze zijn gemaakt (onderaan = eerst). */
export function annotationsOf(annotations: readonly Annotation[], page: number): Annotation[] {
  return annotations.filter((annotation) => annotation.page === page);
}

/** Een annotatie verplaatst over (dx, dy) punten. */
export function moved(annotation: Annotation, dx: number, dy: number): Annotation {
  if (isStroke(annotation)) {
    return {
      ...annotation,
      points: annotation.points.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy })),
    };
  }
  if (annotation.kind === 'line') {
    return {
      ...annotation,
      x1: annotation.x1 + dx,
      y1: annotation.y1 + dy,
      x2: annotation.x2 + dx,
      y2: annotation.y2 + dy,
    };
  }
  return { ...annotation, x: annotation.x + dx, y: annotation.y + dy };
}

/**
 * Een vak uit twee hoeken (in elke volgorde): de linkerbovenhoek en de afmetingen, altijd
 * positief.
 */
export function boxFrom(x1: number, y1: number, x2: number, y2: number) {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

/** Of een annotatie zo klein is dat het een klik was en geen tekening. */
export function tooSmall(annotation: Annotation): boolean {
  if (annotation.kind === 'text') return annotation.text.trim() === '';
  if (isStroke(annotation)) {
    const { width, height } = penBounds(annotation.points);
    return Math.hypot(width, height) < MIN_DRAW;
  }
  if (annotation.kind === 'line') {
    return Math.hypot(annotation.x2 - annotation.x1, annotation.y2 - annotation.y1) < MIN_DRAW;
  }
  return annotation.width < MIN_DRAW || annotation.height < MIN_DRAW;
}

/** Een annotatie, met zijn plek binnen de pagina gehouden (minstens een klein deel blijft zichtbaar). */
export function keptOnPage(
  annotation: Annotation,
  page: { width: number; height: number },
): Annotation {
  const clampX = (x: number) => Math.min(Math.max(x, 0), page.width);
  const clampY = (y: number) => Math.min(Math.max(y, 0), page.height);
  if (annotation.kind === 'line') {
    return {
      ...annotation,
      x1: clampX(annotation.x1),
      y1: clampY(annotation.y1),
      x2: clampX(annotation.x2),
      y2: clampY(annotation.y2),
    };
  }
  if (annotation.kind === 'text') {
    return { ...annotation, x: clampX(annotation.x), y: clampY(annotation.y) };
  }
  if (isStroke(annotation)) {
    // De hele streep schuift mee, zodat hij er hetzelfde uit blijft zien.
    const bounds = penBounds(annotation.points);
    const x = Math.min(Math.max(bounds.x, 0), Math.max(page.width - bounds.width, 0));
    const y = Math.min(Math.max(bounds.y, 0), Math.max(page.height - bounds.height, 0));
    return moved(annotation, x - bounds.x, y - bounds.y);
  }
  const x = Math.min(Math.max(annotation.x, 0), Math.max(page.width - annotation.width, 0));
  const y = Math.min(Math.max(annotation.y, 0), Math.max(page.height - annotation.height, 0));
  return { ...annotation, x, y };
}

/* Tekens die de standaardletter (Helvetica) kan tekenen */

/** Leestekens en letters die naast Latin-1 in "WinAnsi" zitten (het tekenstelsel van PDF's). */
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'.split(''));

/** Of de standaardletter dit teken kan tekenen. Nieuwe regels tellen mee. */
export function canDraw(char: string): boolean {
  if (char === '\n') return true;
  const code = char.codePointAt(0)!;
  if (code >= 0x20 && code <= 0x7e) return true;
  if (code >= 0xa0 && code <= 0xff) return true;
  return WIN_ANSI_EXTRA.has(char);
}

/** De tekens in een tekst die niet getekend kunnen worden, elk één keer. */
export function unsupportedChars(text: string): string[] {
  return [...new Set([...text].filter((char) => !canDraw(char)))];
}

/** De tekst zoals hij getekend wordt: wat niet kan wordt een vraagteken. Regeleinden normaal. */
export function drawableText(text: string): string {
  return [...text.replace(/\r\n?/g, '\n')].map((char) => (canDraw(char) ? char : '?')).join('');
}
