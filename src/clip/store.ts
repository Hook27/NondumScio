import { useEffect, useState } from 'preact/hooks';
import type { Messages } from '../i18n/nl';
import { setUnsavedWork } from '../lib/unsavedWarning';
import { autoCuts, keepValidCuts, makeLayout, makeStrip, RowProfiles, stripKey } from './analysis';
import type { CaptionBlock } from './caption';
import { dateFromName } from './names';
import { canvasReader } from './render';
import { trimBox } from './trim';
import type { Box, ClipOptions, Cut, Layout, PixelSource, Strip } from './types';

/**
 * De toestand van Webpagina knippen. Hij staat buiten de weergave, zodat het werk blijft staan als
 * je even naar een ander onderdeel gaat en terugkomt.
 */

/** Het gereedschap: kader trekken, een strook weglaten, een knip zetten, of het beeld verschuiven. */
export type Tool = 'box' | 'cutOut' | 'cut' | 'hand';

/** Een melding onderaan het linkervak, in de taal van de app. */
export type Message = {
  key: keyof Messages['clip']['msg'];
  values?: Record<string, string | number>;
  warn?: boolean;
};

/** De geopende screenshot. */
export type ClipImage = {
  el: HTMLImageElement;
  url: string;
  W: number;
  H: number;
  name: string;
  size: number;
};

/** Wat er bij één screenshot hoort in de bronvermelding (niet onthouden voor een volgende). */
export type SourceFields = { url: string; date: string; note: string };

type Snapshot = { boxes: Box[]; cuts: Cut[]; autoCuts: boolean };

export type ClipState = {
  image: ClipImage | null;
  boxes: Box[];
  cuts: Cut[];
  /** Knippen automatisch plaatsen; zelf een knip zetten of verslepen zet dit uit. */
  autoCuts: boolean;
  /** Het gekozen kader en de gekozen knip (id), of null. */
  sel: number | null;
  selCut: number | null;
  tool: Tool;
  options: ClipOptions;
  nextId: number;
  /** De zoomfactor: 1 = elke bronpixel één schermpixel. */
  zoom: number;
  undo: Snapshot[];
  redo: Snapshot[];
  message: Message;
  /** De bronvermelding van deze screenshot: URL, datum (JJJJ-MM-DD) en notitie. */
  source: SourceFields;
  /** Er is werk dat nog niet opgeslagen is. */
  unsaved: boolean;
};

/** De doelverhoudingen (breedte : hoogte), in de volgorde van de keuzelijst. */
export const RATIOS = [
  { key: 'a4Landscape', value: 1.4142 },
  { key: 'a4Portrait', value: 0.7071 },
  { key: 'wide', value: 1.7778 },
  { key: 'r32', value: 1.5 },
  { key: 'r43', value: 1.3333 },
  { key: 'r21', value: 2 },
  { key: 'square', value: 1 },
] as const;

export const SCALES = [1, 0.75, 0.5, 0.3333] as const;

export const DEFAULT_OPTIONS: ClipOptions = {
  ratio: 1.4142,
  colsAuto: true,
  cols: 3,
  mode: 'one',
  perImg: 3,
  gapCol: 40,
  margin: 32,
  gapBox: 16,
  snap: true,
  trimTop: true,
  exactRatio: false,
  caption: false,
  captionFileName: false,
  format: 'png',
  quality: 90,
  scale: 1,
};

/** Zoveel stappen kun je terug. */
const UNDO_LIMIT = 150;

const INITIAL: ClipState = {
  image: null,
  boxes: [],
  cuts: [],
  autoCuts: true,
  sel: null,
  selCut: null,
  tool: 'box',
  options: DEFAULT_OPTIONS,
  nextId: 1,
  zoom: 1,
  undo: [],
  redo: [],
  message: { key: 'ready' },
  unsaved: false,
  source: { url: '', date: '', note: '' },
};

let state: ClipState = INITIAL;
const listeners = new Set<() => void>();
/** De metingen van de witregels, per geopende screenshot. */
let profiles: RowProfiles | null = null;
/** Waar de pixels van de geopende screenshot vandaan komen (voor bijsnijden). */
let reader: PixelSource | null = null;

function setState(next: ClipState) {
  state = next;
  setUnsavedWork('clip', next.unsaved);
  for (const listener of listeners) listener();
}

export function getClipState(): ClipState {
  return state;
}

export function useClipState(): ClipState {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const redraw = () => setVersion((n) => n + 1);
    listeners.add(redraw);
    return () => {
      listeners.delete(redraw);
    };
  }, []);
  return state;
}

/** Voor de tests: alles terug naar het begin. */
export function resetClip(): void {
  if (state.image) URL.revokeObjectURL(state.image.url);
  profiles = null;
  reader = null;
  memo = null;
  setState(INITIAL);
}

// ---------------------------------------------------------------- strook en opmaak

let memo: { key: string; source: RowProfiles; strip: Strip | null } | null = null;

/** De strook van de kaders van nu (onthouden zolang de kaders en de ruimte gelijk blijven). */
export function currentStrip(s: ClipState = state): Strip | null {
  if (!s.image || !profiles || s.boxes.length === 0) return null;
  const key = stripKey(s.boxes, s.options.gapBox);
  if (memo?.key === key && memo.source === profiles) return memo.strip;
  const strip = makeStrip(s.boxes, s.options.gapBox, profiles);
  memo = { key, source: profiles, strip };
  return strip;
}

/** De opmaak van de uitvoer, of `null` als er nog niets is. */
export function currentLayout(
  s: ClipState = state,
  caption?: (w: number, index: number, count: number) => CaptionBlock,
): Layout | null {
  const strip = currentStrip(s);
  return strip ? makeLayout(strip, s.boxes, s.cuts, s.options, caption) : null;
}

// ---------------------------------------------------------------- wijzigen

const snapshot = (s: ClipState): Snapshot => ({
  boxes: s.boxes,
  cuts: s.cuts,
  autoCuts: s.autoCuts,
});

/**
 * Elke wijziging komt hier langs: knippen buiten hun kader vervallen, automatische knippen worden
 * opnieuw berekend, en met `before` kan het ongedaan gemaakt worden.
 */
export function commit(
  change: Partial<ClipState>,
  options: { before?: Snapshot | ClipState; message?: Message } = {},
): void {
  let next: ClipState = { ...state, ...change };
  if (next.image) {
    next.cuts = keepValidCuts(next.boxes, next.cuts);
    if (next.autoCuts) {
      const strip = currentStrip(next);
      const cuts = strip ? autoCuts(strip, next.options, next.nextId) : [];
      next = { ...next, cuts, nextId: next.nextId + cuts.length };
    }
  }
  if (next.sel !== null && !next.boxes.some((b) => b.id === next.sel)) next.sel = null;
  if (next.selCut !== null && !next.cuts.some((c) => c.id === next.selCut)) next.selCut = null;
  if (options.before) {
    const undo = [...state.undo, snapshot(options.before as ClipState)].slice(-UNDO_LIMIT);
    next = { ...next, undo, redo: [] };
  }
  if (options.message) next.message = options.message;
  // Met `before` is er altijd iets veranderd (ook als het slepen het al live had getoond).
  const changedWork =
    options.before !== undefined ||
    next.boxes !== state.boxes ||
    next.cuts !== state.cuts ||
    next.options !== state.options;
  if (changedWork) next.unsaved = next.image !== null && next.boxes.length > 0;
  setState(next);
}

/**
 * Tijdens het slepen: alleen de kaders en knippen bijwerken, zonder opnieuw te rekenen en zonder
 * ongedaan-stap. Bij het loslaten volgt één `commit`.
 */
export function live(change: Pick<Partial<ClipState>, 'boxes' | 'cuts' | 'autoCuts'>): void {
  setState({ ...state, ...change });
}

/** Alleen een andere melding, keuze of gereedschap: geen werk veranderd. */
export function setView(
  change: Partial<Pick<ClipState, 'sel' | 'selCut' | 'tool' | 'zoom' | 'message'>>,
): void {
  setState({ ...state, ...change });
}

export function say(message: Message): void {
  setView({ message });
}

export function undo(): void {
  const previous = state.undo[state.undo.length - 1];
  if (!previous) return;
  const redo = [...state.redo, snapshot(state)];
  commit({ ...previous, undo: state.undo.slice(0, -1), redo }, { message: { key: 'undone' } });
}

export function redo(): void {
  const next = state.redo[state.redo.length - 1];
  if (!next) return;
  const undoList = [...state.undo, snapshot(state)];
  commit(
    { ...next, undo: undoList, redo: state.redo.slice(0, -1) },
    { message: { key: 'redone' } },
  );
}

/** Een keuze wijzigen. Een andere verhouding of aantal kolommen zet automatisch knippen weer aan. */
export function setOption<K extends keyof ClipOptions>(key: K, value: ClipOptions[K]): void {
  const options = { ...state.options, [key]: value };
  if (key === 'cols') options.colsAuto = false;
  const reauto =
    ['ratio', 'cols', 'colsAuto', 'mode', 'perImg'].includes(key) &&
    state.boxes.length > 0 &&
    !state.autoCuts;
  commit(reauto ? { options, autoCuts: true } : { options }, reauto ? { before: state } : {});
}

export function markSaved(): void {
  setState({ ...state, unsaved: false });
}

// ---------------------------------------------------------------- openen en sluiten

/** Opent een screenshot; de kaders en knippen van de vorige gaan weg. */
export async function openImage(file: File): Promise<void> {
  if (!file.type.startsWith('image/')) {
    say({ key: 'notImage', warn: true });
    return;
  }
  say({ key: 'loading', values: { size: file.size } });
  const url = URL.createObjectURL(file);
  const el = new Image();
  try {
    // onload en niet decode(): die rondt niet af in een verborgen tabblad.
    await new Promise<void>((resolve, reject) => {
      el.onload = () => resolve();
      el.onerror = () => reject(new Error('load'));
      el.src = url;
    });
    if (!el.naturalWidth) throw new Error('empty');
  } catch {
    URL.revokeObjectURL(url);
    say({ key: 'loadFailed', warn: true });
    return;
  }
  if (state.image) URL.revokeObjectURL(state.image.url);
  const W = el.naturalWidth;
  const H = el.naturalHeight;
  reader = canvasReader(el);
  profiles = new RowProfiles(reader, H);
  memo = null;
  const name = file.name || 'screenshot.png';
  // Nieuwe pagina, nieuwe bron: de URL en notitie van de vorige horen er niet meer bij. De datum
  // komt uit de bestandsnaam (GoFullPage zet daar de datum van de screenshot in), anders vandaag.
  setState({
    ...INITIAL,
    options: state.options,
    tool: state.tool === 'hand' ? 'box' : state.tool,
    image: { el, url, W, H, name, size: file.size },
    source: { url: '', note: '', date: dateFromName(name) ?? today() },
    message: { key: 'loaded', values: { w: W, h: H } },
  });
}

/** Sluit de screenshot; de keuzes voor indeling en uitvoer blijven. */
export function closeImage(): void {
  if (state.image) URL.revokeObjectURL(state.image.url);
  profiles = null;
  reader = null;
  memo = null;
  setState({ ...INITIAL, options: state.options });
}

/** Voor de tests: een screenshot "openen" zonder echte afbeelding. */
export function openTestImage(image: ClipImage, read: PixelSource): void {
  reader = read;
  profiles = new RowProfiles(read, image.H);
  memo = null;
  setState({
    ...INITIAL,
    options: state.options,
    image,
    source: { url: '', note: '', date: dateFromName(image.name) ?? today() },
  });
}

/** Vandaag als JJJJ-MM-DD (lokale tijd). */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Een veld van de bronvermelding wijzigen (met kaders telt dat als niet-opgeslagen werk). */
export function setSource(change: Partial<SourceFields>): void {
  setState({
    ...state,
    source: { ...state.source, ...change },
    unsaved:
      state.unsaved || (state.image !== null && state.boxes.length > 0 && state.options.caption),
  });
}

/** Witranden bijsnijden: van het gekozen kader, of van alle kaders. */
export function trimBoxes(): void {
  const now = state;
  if (!reader || now.boxes.length === 0) return;
  const read = reader;
  const ids = now.sel !== null ? [now.sel] : now.boxes.map((b) => b.id);
  let n = 0;
  const boxes = now.boxes.map((b) => {
    if (!ids.includes(b.id)) return b;
    const trimmed = trimBox(read, b);
    if (!trimmed) return b;
    n++;
    return trimmed;
  });
  if (n === 0) {
    say({ key: 'nothingToTrim' });
    return;
  }
  // Knippen in een bijgesneden kader die erbuiten vallen, gaan weg (zie commit).
  commit(
    { boxes },
    { before: now, message: { key: n === 1 ? 'trimmedOne' : 'trimmedOther', values: { n } } },
  );
}
