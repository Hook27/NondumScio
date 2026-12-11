import { useEffect, useState } from 'preact/hooks';
import type { Messages } from '../i18n/nl';
import { browserStorage, type KeyedStorage } from '../lib/storage';
import { setUnsavedWork } from '../lib/unsavedWarning';
import { autoCuts, keepValidCuts, makeLayout, makeStrip, RowProfiles, stripKey } from './analysis';
import type { CaptionBlock } from './caption';
import { addBox } from './edit';
import { dateFromName } from './names';
import {
  loadAutosave,
  loadMoreOpen,
  loadOptions,
  saveAutosave,
  saveMoreOpen,
  saveOptions,
} from './persist';
import {
  makeProject,
  optionsFromProject,
  parseProject,
  projectMismatch,
  sourceFromProject,
  workFromProject,
  type ProjectData,
} from './project';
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
  /** De SHA-256 van het bestand (hex), zodra die berekend is. */
  sha: string | null;
};

/** Een project dat niet bij de geopende screenshot lijkt te horen: eerst vragen. */
export type Mismatch = { reason: 'size' | 'sha'; project: ProjectData };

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
  /** Een project dat niet past en waarover nog gevraagd wordt, of null. */
  mismatch: Mismatch | null;
  /** Het automatisch bewaren lukt niet: de opslag van de browser is vol. */
  storageFull: boolean;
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
  autoTrim: true,
  exactRatio: false,
  caption: false,
  captionFileName: false,
  ocr: false,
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
  mismatch: null,
  storageFull: false,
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
  scheduleAutosave();
  for (const listener of listeners) listener();
}

// ---------------------------------------------------------------- bewaren in de browser

/** De opslag van de browser (in tests een nep-opslag), en of de keuzes al gelezen zijn. */
let storage: KeyedStorage | null | undefined;
let optionsLoaded = false;
/** Een project dat gelezen is voordat de bijbehorende screenshot open was. */
let pendingProject: ProjectData | null = null;
/** Pas automatisch bewaren als duidelijk is of er eerder werk te herstellen was. */
let restoreChecked = false;
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
/** Wat er het laatst bewaard is (zonder tijdstempel), om niet steeds hetzelfde te schrijven. */
let lastSaved = '';

const store = () => (storage === undefined ? (storage = browserStorage()) : storage);

/** Staat "Meer instellingen" bij Indeling open, en dat onthouden. */
export const moreOpen = (): boolean => loadMoreOpen(store());
export const rememberMoreOpen = (open: boolean): void => saveMoreOpen(open, store());

/** Voor de tests: een eigen opslag. */
export function setClipStorage(next: KeyedStorage | null): void {
  storage = next;
  optionsLoaded = false;
}

/** Haalt de keuzes van de vorige keer op (één keer). */
export function loadRememberedOptions(): void {
  if (optionsLoaded) return;
  optionsLoaded = true;
  setState({ ...state, options: loadOptions(DEFAULT_OPTIONS, store()) });
}

/** Het werk zoals het bewaard wordt, zonder tijdstempel (om veranderingen te zien). */
function workKey(s: ClipState): string {
  return JSON.stringify([s.boxes, s.cuts, s.autoCuts, s.options, s.source]);
}

function scheduleAutosave() {
  const s = state;
  if (!s.image?.sha || !restoreChecked || workKey(s) === lastSaved) return;
  if (autosaveTimer !== null) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(flushAutosave, 600);
}

/** Bewaart het werk aan de screenshot nu meteen (en niet pas na de korte wachttijd). */
export function flushAutosave(): void {
  if (autosaveTimer !== null) clearTimeout(autosaveTimer);
  autosaveTimer = null;
  const s = state;
  if (!s.image?.sha || !restoreChecked) return;
  const key = workKey(s);
  if (key === lastSaved) return;
  const project = s.boxes.length ? makeProject(s, s.options, s.source, s.image, new Date()) : null;
  const ok = saveAutosave(s.image.sha, project, store());
  if (ok) lastSaved = key;
  // Een probleem met de opslag melden (en weer weghalen zodra het lukt); geen opslag: geen melding.
  const full = !ok && store() !== null;
  if (full !== s.storageFull) {
    state = { ...state, storageFull: full };
    for (const listener of listeners) listener();
  }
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
  if (autosaveTimer !== null) clearTimeout(autosaveTimer);
  autosaveTimer = null;
  profiles = null;
  reader = null;
  memo = null;
  pendingProject = null;
  restoreChecked = false;
  lastSaved = '';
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
  options: {
    /** De toestand ervoor, voor Ctrl+Z; meerdere = evenveel stappen terug (de oudste eerst). */
    before?: Snapshot | ClipState | readonly (Snapshot | ClipState)[];
    message?: Message;
  } = {},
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
    const befores = Array.isArray(options.before) ? options.before : [options.before];
    const undo = [...state.undo, ...befores.map((b) => snapshot(b as ClipState))].slice(
      -UNDO_LIMIT,
    );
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

/**
 * Het voorstel bij een te kleine tekst op A4 overnemen: meerdere afbeeldingen met `perImg` kolommen
 * elk, met automatische knippen (net als bij zelf instellen bij Indeling).
 */
export function applyPdfAdvice(perImg: number): void {
  const options: ClipOptions = { ...state.options, mode: 'many', perImg };
  commit(
    { options, autoCuts: true },
    {
      ...(state.autoCuts ? {} : { before: state }),
      message: { key: perImg === 1 ? 'adviceOne' : 'adviceOther', values: { n: perImg } },
    },
  );
  saveOptions(state.options, store());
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
  // Onthouden voor een volgende keer (lukt dat niet, dan is het alleen een gemak minder).
  saveOptions(state.options, store());
}

export function markSaved(): void {
  setState({ ...state, unsaved: false });
}

// ---------------------------------------------------------------- openen en sluiten

/** Opent een screenshot; de kaders en knippen van de vorige gaan weg. */
export async function openImage(file: File): Promise<void> {
  flushAutosave();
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
  restoreChecked = false;
  // Nieuwe pagina, nieuwe bron: de URL en notitie van de vorige horen er niet meer bij. De datum
  // komt uit de bestandsnaam (GoFullPage zet daar de datum van de screenshot in), anders vandaag.
  setState({
    ...INITIAL,
    options: state.options,
    tool: state.tool === 'hand' ? 'box' : state.tool,
    image: { el, url, W, H, name, size: file.size, sha: null },
    source: { url: '', note: '', date: dateFromName(name) ?? today() },
    message: { key: 'loaded', values: { w: W, h: H } },
  });
  const sha = await sha256(file);
  // Intussen een andere screenshot geopend, of gesloten: dan niets meer doen.
  if (state.image?.el !== el) return;
  afterHash(sha);
}

/** De SHA-256 van een bestand (hex), of null als de browser dat niet kan. */
async function sha256(file: Blob): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

/**
 * Als de SHA-256 bekend is: een klaargezet project toepassen, of anders eerder werk aan deze
 * screenshot terugzetten (alleen als er nog geen kaders zijn). Pas daarna wordt er bewaard, zodat
 * een lege begintoestand het bewaarde werk niet overschrijft.
 */
function afterHash(sha: string | null) {
  const image = state.image;
  if (!image) return;
  setState({ ...state, image: { ...image, sha } });
  if (pendingProject) {
    const project = pendingProject;
    pendingProject = null;
    applyProject(project, 'file');
  } else if (sha && state.boxes.length === 0) {
    const saved = loadAutosave(sha, store());
    if (saved) applyProject(saved, 'restore');
  }
  restoreChecked = true;
  lastSaved = '';
  scheduleAutosave();
}

/**
 * Zet een project op de geopende screenshot: kaders, knippen, keuzes en de bronvermelding. Bij een
 * bestand dat niet lijkt te passen eerst vragen (`force` = de vraag is met ja beantwoord). Ctrl+Z
 * maakt het ongedaan.
 */
export function applyProject(
  project: ProjectData,
  from: 'file' | 'restore',
  force = false,
): boolean {
  const image = state.image;
  if (!image) return false;
  if (from === 'file' && !force) {
    const reason = projectMismatch(project, image);
    if (reason) {
      setState({ ...state, mismatch: { reason, project } });
      return false;
    }
  }
  const work = workFromProject(project, image.W, image.H, state.nextId);
  const options = { ...state.options, ...optionsFromProject(project.opts) };
  const source = { ...state.source, ...sourceFromProject(project.opts) };
  const n = work.boxes.length;
  const key =
    from === 'file'
      ? n === 1
        ? 'appliedOne'
        : 'appliedOther'
      : n === 1
        ? 'restoredOne'
        : 'restoredOther';
  commit(
    { ...work, options, source, sel: null, selCut: null, mismatch: null },
    { before: state, message: { key, values: { n } } },
  );
  saveOptions(state.options, store());
  return true;
}

/** Het antwoord op de vraag of een project dat niet lijkt te passen, toch toegepast moet worden. */
export function answerMismatch(apply: boolean): void {
  const m = state.mismatch;
  if (!m) return;
  setState({ ...state, mismatch: null });
  if (apply) applyProject(m.project, 'file', true);
}

/**
 * Leest een projectbestand. Is er een screenshot open, dan wordt het toegepast; anders (of met
 * `wait`, als de screenshot er tegelijk bij zit) staat het klaar tot de screenshot geopend wordt.
 */
export async function openProjectFile(file: File, wait = false): Promise<void> {
  let text: string;
  try {
    text = await file.text();
  } catch {
    say({ key: 'projectJson', warn: true });
    return;
  }
  const project = parseProject(text);
  if (project === 'json') return say({ key: 'projectJson', warn: true });
  if (project === 'notProject') return say({ key: 'notProject', warn: true });
  if (state.image && !wait) {
    applyProject(project, 'file');
    return;
  }
  pendingProject = project;
  say({ key: 'projectPending', values: { name: project.bron?.naam ?? '' } });
}

/** Wat er geopend wordt (kiezen, slepen): een screenshot, een project, of beide tegelijk. */
export async function openFiles(files: readonly File[]): Promise<void> {
  const isJson = (f: File) => /\.json$/i.test(f.name) || f.type === 'application/json';
  const project = files.find(isJson);
  const image = files.find((f) => f.type.startsWith('image/'));
  if (project) await openProjectFile(project, image !== undefined);
  if (image) await openImage(image);
  else if (!project && files[0]) await openImage(files[0]);
}

/** Het werk van nu als project (voor Project opslaan). */
export function currentProject(): ProjectData | null {
  const s = state;
  if (!s.image) return null;
  return makeProject(s, s.options, s.source, s.image, new Date());
}

/** Sluit de screenshot; de keuzes voor indeling en uitvoer blijven. */
export function closeImage(): void {
  // Het laatste werk nog bewaren; het bewaarde werk blijft staan voor een volgende keer.
  flushAutosave();
  restoreChecked = false;
  if (state.image) URL.revokeObjectURL(state.image.url);
  profiles = null;
  reader = null;
  memo = null;
  setState({ ...INITIAL, options: state.options });
}

/** Voor de tests: een screenshot "openen" zonder echte afbeelding (met SHA-256 `image.sha`). */
export function openTestImage(image: ClipImage, read: PixelSource): void {
  flushAutosave();
  restoreChecked = false;
  reader = read;
  profiles = new RowProfiles(read, image.H);
  memo = null;
  setState({
    ...INITIAL,
    options: state.options,
    image: { ...image, sha: null },
    source: { url: '', note: '', date: dateFromName(image.name) ?? today() },
  });
  afterHash(image.sha);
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
/**
 * Een net getrokken kader toevoegen. Staat "Nieuw kader meteen bijsnijden" aan en valt er iets bij te
 * snijden, dan gebeurt dat meteen, als eigen stap: Ctrl+Z zet de getrokken rand terug. De getrokken
 * rand wordt dan niet eerst geanalyseerd (bij een groot kader scheelt dat seconden); ongedaan maken
 * rekent de knippen opnieuw uit.
 */
export function addDrawnBox(box: Box, before: Snapshot | ClipState): void {
  const now = state;
  const added = addBox(now.boxes, box);
  const n = added.index + 1;
  const trimmed = now.options.autoTrim && reader ? trimBox(reader, box) : null;
  const change = { sel: box.id, nextId: now.nextId + 1 };
  if (!trimmed) {
    commit(
      { ...change, boxes: added.boxes },
      { before, message: { key: 'boxAdded', values: { n, w: box.w, h: box.h } } },
    );
    return;
  }
  const drawn: Snapshot = {
    boxes: added.boxes,
    cuts: keepValidCuts(added.boxes, now.cuts),
    autoCuts: now.autoCuts,
  };
  commit(
    { ...change, boxes: added.boxes.map((b) => (b.id === box.id ? trimmed : b)) },
    {
      before: [before, drawn],
      message: { key: 'boxAddedTrimmed', values: { n, w: trimmed.w, h: trimmed.h } },
    },
  );
}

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
