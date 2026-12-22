import { useEffect, useState } from 'preact/hooks';
import { setUnsavedWork } from '../lib/unsavedWarning';
import type { Protection } from '../pdf/protection';
import { loadDb, saveDb, type RenameDb } from './database';
import type { DateCandidate } from './recognize';

/** Eén geopende PDF met wat erin herkend is en wat de gebruiker ervan maakt. */
export type RenameDoc = {
  id: number;
  file: File;
  include: boolean;
  /** Herkende tekst (regels), leeg als de PDF geen tekstlaag heeft. */
  lines: string[];
  dates: DateCandidate[];
  date: string;
  sender: string;
  subject: string;
  /** Afzender of onderwerp is herkend uit de database (tot je het veld zelf aanpast). */
  senderRec: boolean;
  subjectRec: boolean;
  manualName: boolean;
  customName: string;
  showText: boolean;
  error: boolean;
  /** Aantal pagina's (voor het samenvoegen); 0 als de PDF niet te lezen was. */
  pageCount: number;
  /** Beveiligd of ondertekend (voor het samenvoegen), of `null`. */
  protection: Protection | null;
  /** Tekstherkenning voor een scan zonder tekstlaag: niet nodig, bezig, klaar, niets gevonden, mislukt. */
  ocr: 'none' | 'waiting' | 'done' | 'empty' | 'failed';
  /**
   * Een brief mét tekstlaag maar zonder duidelijke briefdatum: de datum zoeken met
   * tekstherkenning. Niet nodig, bezig, gevonden, niet gevonden, mislukt.
   */
  dateOcr: 'none' | 'waiting' | 'found' | 'notFound' | 'failed';
};

/** Hoever de tekstherkenning is: eerst laden (0 tot 1), dan brief voor brief. */
export type OcrProgress = { loading: number | null; done: number; total: number };

/** Een al hernoemde PDF die je los toevoegt, alleen om mee samen te voegen. */
export type ExtraDoc = {
  id: number;
  file: File;
  /** JJMMDD uit de bestandsnaam, of leeg. */
  date: string;
  pageCount: number;
  protection: Protection | null;
  error: boolean;
};

/** Wat de tool laat zien: de brieven om te hernoemen, ze samenvoegen, of de database. */
export type RenameView = 'rename' | 'merge' | 'database';

export type RenameState = {
  view: RenameView;
  docs: RenameDoc[];
  reading: boolean;
  /** Tijdens het lezen: de tekstherkenning van scans zonder tekstlaag. */
  ocrProgress: OcrProgress | null;
  showAll: boolean;
  /** De melding na het downloaden (of na opnieuw herkennen). */
  saved: string | null;
  /** Er is iets veranderd sinds het laatste downloaden. */
  changed: boolean;
  /** Samenvoegen: los toegevoegde, al hernoemde PDF's. */
  extras: ExtraDoc[];
  /** Samenvoegen: de eigen volgorde (ids) na schuiven, of `null` om op datum te sorteren. */
  mergeOrder: number[] | null;
  /** Samenvoegen: de PDF's (ids) die uitgezet zijn. */
  mergeSkip: ReadonlySet<number>;
  /** Samenvoegen: een bladwijzer per brief, met zijn nieuwe naam. */
  bookmarks: boolean;
};

const INITIAL: RenameState = {
  view: 'rename',
  docs: [],
  reading: false,
  ocrProgress: null,
  showAll: true,
  saved: null,
  changed: false,
  extras: [],
  mergeOrder: null,
  mergeSkip: new Set(),
  bookmarks: true,
};

/**
 * De PDF's (id's) waarvan de beveiliging eraf mag bij het samenvoegen (zie `useUnlockDialog`).
 * Geldt tot Wissen; een nieuw toegevoegde PDF heeft een nieuw nummer en wordt dus opnieuw gevraagd.
 */
export const unlockApproved = new Set<number>();
/** Hetzelfde voor ondertekende PDF's zonder beveiliging: hiervan is de waarschuwing gelezen. */
export const signedApproved = new Set<number>();

/** Wat Wissen leeg maakt: de brieven, de losse PDF's en wat je bij samenvoegen koos. */
export function clearRename(): void {
  unlockApproved.clear();
  signedApproved.clear();
  setRenameState(() => ({
    docs: [],
    extras: [],
    mergeOrder: null,
    mergeSkip: new Set(),
    saved: null,
    changed: false,
  }));
}

let lastId = 0;

/** Een nieuw nummer voor een brief of losse PDF; uniek over beide. */
export function newId(): number {
  lastId += 1;
  return lastId;
}

/**
 * De stand van Slim hernoemen, buiten het scherm bewaard: wie naar een andere taak gaat en terugkomt,
 * vindt alles terug zoals het was (zolang de pagina open blijft). Los van de gewone taken.
 */
let state: RenameState = INITIAL;
const listeners = new Set<() => void>();

/*
 * De database met afzenders en onderwerpen. Die staat in de browser en blijft dus ook na het
 * sluiten; hij wordt pas gelezen als de tool hem nodig heeft. Elke wijziging wordt meteen bewaard.
 */
let db: RenameDb | null = null;

export function getRenameState(): RenameState {
  return state;
}

export function setRenameState(change: (current: RenameState) => Partial<RenameState>): void {
  state = { ...state, ...change(state) };
  syncWarning();
  notify();
}

function notify() {
  for (const listener of listeners) listener();
}

/** Opnieuw tekenen als de stand of de database verandert. */
function useRedraw() {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const redraw = () => setVersion((n) => n + 1);
    listeners.add(redraw);
    return () => {
      listeners.delete(redraw);
    };
  }, []);
}

/** De stand, en opnieuw tekenen als die verandert. */
export function useRenameState(): RenameState {
  useRedraw();
  return state;
}

/** Alleen voor tests: begin opnieuw. */
export function resetRenameState(): void {
  setRenameState(() => INITIAL);
  unlockApproved.clear();
  signedApproved.clear();
  db = null;
  dbUnsaved = false;
}

export function getRenameDb(): RenameDb {
  return (db ??= loadDb());
}

/** Kon de database de laatste keer niet in de browser bewaard worden (vol of geblokkeerd)? */
let dbUnsaved = false;

export function setRenameDb(next: RenameDb): void {
  if (next === db) return;
  db = next;
  dbUnsaved = !saveDb(next);
  notify();
}

/** Of de database niet bewaard kon worden (dan een melding), en opnieuw tekenen als dat verandert. */
export function useRenameDbUnsaved(): boolean {
  useRedraw();
  return dbUnsaved;
}

/** De database, en opnieuw tekenen als die verandert. */
export function useRenameDb(): RenameDb {
  useRedraw();
  return getRenameDb();
}

/*
 * Sluit iemand het tabblad of herlaadt hij met resultaten die nog niet gedownload zijn, dan
 * waarschuwt de browser (zoals bij de gewone taken): die stand gaat dan wel verloren.
 */
function syncWarning() {
  setUnsavedWork('rename', state.changed && state.docs.length > 0);
}
