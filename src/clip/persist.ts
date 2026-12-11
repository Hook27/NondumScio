import { readItem, writeItem, type KeyedStorage } from '../lib/storage';
import { isProject, optionsFromProject, type ProjectData } from './project';
import type { ClipOptions } from './types';

/**
 * Wat Webpagina knippen in de opslag van de browser bewaart: de keuzes (zodat ze er de volgende
 * keer weer staan), en per screenshot (op SHA-256) het werk, automatisch, voor hooguit `MAX_PROJECTS`
 * screenshots. Is de opslag vol, dan gaan eerst de oudst bewaarde screenshots weg.
 */

export const OPTIONS_KEY = 'nondumscio:clip:options';
export const PROJECT_PREFIX = 'nondumscio:clip:project:';
/** De volgorde waarin screenshots bewaard zijn (oudste eerst), als lijst van SHA-256's. */
export const INDEX_KEY = 'nondumscio:clip:projects';
export const MAX_PROJECTS = 40;
/** Of het blok "Meer instellingen" bij Indeling open staat. */
export const MORE_KEY = 'nondumscio:clip:more';

/** Staat "Meer instellingen" open (de vorige keer)? Standaard dicht. */
export function loadMoreOpen(storage: KeyedStorage | null): boolean {
  return readItem(MORE_KEY, storage) === '1';
}

/** Onthoudt of "Meer instellingen" open staat (lukt dat niet, dan is het alleen een gemak minder). */
export function saveMoreOpen(open: boolean, storage: KeyedStorage | null): void {
  writeItem(MORE_KEY, open ? '1' : '0', storage);
}

/** De keuzes van de vorige keer, aangevuld met de standaardkeuzes. */
export function loadOptions(defaults: ClipOptions, storage: KeyedStorage | null): ClipOptions {
  const raw = readItem(OPTIONS_KEY, storage);
  if (!raw) return defaults;
  try {
    // Zelfde vorm als de keuzes in een project, zodat er één controle is op soort en grenzen.
    const parsed: unknown = JSON.parse(raw);
    const options = { ...defaults, ...optionsFromProject(parsed) };
    // Alleen een voorkeur, die niet in een project staat.
    const autoTrim = (parsed as { autoTrim?: unknown } | null)?.autoTrim;
    if (typeof autoTrim === 'boolean') options.autoTrim = autoTrim;
    return options;
  } catch {
    return defaults;
  }
}

/** Onthoudt de keuzes. Bij volle opslag maken bewaarde screenshots plaats. */
export function saveOptions(options: ClipOptions, storage: KeyedStorage | null): boolean {
  const o = options;
  const value = JSON.stringify({
    ratio: String(o.ratio),
    exactRatio: o.exactRatio,
    colsAuto: o.colsAuto,
    cols: o.cols,
    mode: o.mode === 'many' ? 'meer' : 'een',
    perImg: o.perImg,
    gapCol: o.gapCol,
    margin: o.margin,
    gapBox: o.gapBox,
    snap: o.snap,
    trimTop: o.trimTop,
    autoTrim: o.autoTrim,
    fmt: o.format === 'pdf' ? 'png' : o.format,
    pdf: o.format === 'pdf',
    ocr: o.ocr,
    q: o.quality,
    scale: String(o.scale),
    caption: o.caption,
    capName: o.captionFileName,
  });
  return writeItem(OPTIONS_KEY, value, storage, () => forgetOldestProject(storage));
}

function readIndex(storage: KeyedStorage | null): string[] {
  try {
    const raw: unknown = JSON.parse(readItem(INDEX_KEY, storage) ?? '[]');
    return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

function writeIndex(index: readonly string[], storage: KeyedStorage | null): boolean {
  return writeItem(INDEX_KEY, JSON.stringify(index), storage);
}

/** Haalt de oudst bewaarde screenshot weg (niet `keep`); geeft of er iets weg is. */
export function forgetOldestProject(storage: KeyedStorage | null, keep?: string): boolean {
  if (!storage) return false;
  const index = readIndex(storage);
  const oldest = index.find((sha) => sha !== keep);
  if (oldest === undefined) return false;
  try {
    storage.removeItem(PROJECT_PREFIX + oldest);
  } catch {
    return false;
  }
  writeIndex(
    index.filter((sha) => sha !== oldest),
    storage,
  );
  return true;
}

/** Het bewaarde werk aan een screenshot, of null. */
export function loadAutosave(sha: string, storage: KeyedStorage | null): ProjectData | null {
  try {
    const raw: unknown = JSON.parse(readItem(PROJECT_PREFIX + sha, storage) ?? 'null');
    return isProject(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Bewaart het werk aan een screenshot (achteraan in de volgorde: het nieuwst), of haalt het weg als
 * er geen kaders zijn. Meer dan `MAX_PROJECTS`: de oudste gaan weg. Geeft of het gelukt is.
 */
export function saveAutosave(
  sha: string,
  project: ProjectData | null,
  storage: KeyedStorage | null,
): boolean {
  if (!storage) return false;
  let index = readIndex(storage).filter((s) => s !== sha);
  if (!project || project.boxes.length === 0) {
    try {
      storage.removeItem(PROJECT_PREFIX + sha);
    } catch {
      // Niet weg te halen: dan blijft het staan; bij openen wordt het weer hersteld.
    }
    return writeIndex(index, storage);
  }
  // Bij volle opslag gaan de oudste andere screenshots weg. (De oude kopie van deze screenshot
  // weghalen helpt niet: bij overschrijven telt de browser die al niet mee.)
  const ok = writeItem(PROJECT_PREFIX + sha, JSON.stringify(project), storage, () =>
    forgetOldestProject(storage, sha),
  );
  if (!ok) return false;
  // De volgorde opnieuw lezen: ruimte maken kan er screenshots uit gehaald hebben.
  index = [...readIndex(storage).filter((s) => s !== sha), sha];
  while (index.length > MAX_PROJECTS) {
    const oldest = index.shift()!;
    try {
      storage.removeItem(PROJECT_PREFIX + oldest);
    } catch {
      // Zie hierboven.
    }
  }
  return writeIndex(index, storage);
}
