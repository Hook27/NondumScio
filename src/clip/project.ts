import type { Box, ClipOptions, Cut, ImageFormat } from './types';

/**
 * Het projectbestand (`.knipper.json`) in precies het formaat van de losse pagina-knipper.html,
 * zodat projecten uitwisselbaar zijn: wat de losse tool opslaat, opent hier, en andersom. Ook het
 * automatisch bewaren per screenshot gebruikt dit formaat. Zonder weergave en zonder opslag.
 */

/** De keuzes zoals de losse tool ze noemt (andere namen, de verhouding en schaal als tekst). */
export type OriginalOptions = {
  ratio: string;
  exactRatio: boolean;
  colsAuto: boolean;
  cols: number;
  mode: 'een' | 'meer';
  perImg: number;
  gapCol: number;
  margin: number;
  gapBox: number;
  snap: boolean;
  trimTop: boolean;
  /** De losse tool kent geen PDF: daar staat dan PNG, met `pdf: true` ernaast. */
  fmt: Exclude<ImageFormat, 'pdf'>;
  pdf?: boolean;
  /** Ook een eigen sleutel: tekst herkennen bij PDF. */
  ocr?: boolean;
  q: number;
  scale: string;
  caption: boolean;
  capName: boolean;
  url: string;
  note: string;
  date: string;
  outname: string;
};

export type ProjectData = {
  app: 'pagina-knipper';
  versie: 1;
  opgeslagen: string;
  bron: { naam: string; grootte: number; W: number; H: number; sha256: string | null };
  boxes: Box[];
  cuts: Cut[];
  autoCuts: boolean;
  opts: OriginalOptions;
};

/** De velden van de bronvermelding (horen bij één screenshot). */
export type ProjectSource = { url: string; date: string; note: string };

/** De screenshot waar een project bij hoort. */
export type ProjectImage = { name: string; size: number; W: number; H: number; sha: string | null };

/** Maakt een project van het werk van nu. */
export function makeProject(
  work: { boxes: readonly Box[]; cuts: readonly Cut[]; autoCuts: boolean },
  options: ClipOptions,
  source: ProjectSource,
  image: ProjectImage,
  savedAt: Date,
): ProjectData {
  return {
    app: 'pagina-knipper',
    versie: 1,
    opgeslagen: savedAt.toISOString(),
    bron: { naam: image.name, grootte: image.size, W: image.W, H: image.H, sha256: image.sha },
    boxes: work.boxes.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
    cuts: work.cuts.map(({ id, b, sy }) => ({ id, b, sy })),
    autoCuts: work.autoCuts,
    opts: {
      ratio: String(options.ratio),
      exactRatio: options.exactRatio,
      colsAuto: options.colsAuto,
      cols: options.cols,
      mode: options.mode === 'many' ? 'meer' : 'een',
      perImg: options.perImg,
      gapCol: options.gapCol,
      margin: options.margin,
      gapBox: options.gapBox,
      snap: options.snap,
      trimTop: options.trimTop,
      fmt: options.format === 'pdf' ? 'png' : options.format,
      pdf: options.format === 'pdf',
      ocr: options.ocr,
      q: options.quality,
      scale: String(options.scale),
      caption: options.caption,
      capName: options.captionFileName,
      url: source.url,
      note: source.note,
      date: source.date,
      outname: '',
    },
  };
}

/** Waarom een bestand geen bruikbaar project is. */
export type ProjectProblem = 'json' | 'notProject';

/** Leest een projectbestand; een tekst die geen project is, geeft een reden. */
export function parseProject(text: string): ProjectData | ProjectProblem {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return 'json';
  }
  return isProject(raw) ? raw : 'notProject';
}

/** Is dit (ongeveer) een project van de knipper? De rest wordt bij toepassen gecontroleerd. */
export function isProject(raw: unknown): raw is ProjectData {
  const p = raw as Partial<ProjectData> | null;
  return (
    typeof p === 'object' && p !== null && p.app === 'pagina-knipper' && Array.isArray(p.boxes)
  );
}

/** Past het project bij de geopende screenshot? Een andere maat weegt zwaarder dan een andere SHA. */
export function projectMismatch(project: ProjectData, image: ProjectImage): 'size' | 'sha' | null {
  const src = project.bron ?? ({} as Partial<ProjectData['bron']>);
  if (src.W && (src.W !== image.W || src.H !== image.H)) return 'size';
  if (src.sha256 && image.sha && src.sha256 !== image.sha) return 'sha';
  return null;
}

const FORMATS: readonly ImageFormat[] = ['png', 'jpeg', 'webp'];

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isString = (v: unknown): v is string => typeof v === 'string';

/**
 * De keuzes uit een project, als aanvulling op de keuzes van nu: alleen wat er is en het goede soort
 * heeft (zoals de losse tool doet). Getallen worden begrensd zoals de velden ze toestaan.
 */
export function optionsFromProject(opts: unknown): Partial<ClipOptions> {
  const o = (typeof opts === 'object' && opts !== null ? opts : {}) as Record<string, unknown>;
  const out: Partial<ClipOptions> = {};
  const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));
  const ratio = isString(o.ratio) ? parseFloat(o.ratio) : NaN;
  if (Number.isFinite(ratio) && ratio > 0) out.ratio = ratio;
  const scale = isString(o.scale) ? parseFloat(o.scale) : NaN;
  if (Number.isFinite(scale) && scale > 0 && scale <= 1) out.scale = scale;
  if (isBool(o.exactRatio)) out.exactRatio = o.exactRatio;
  if (isBool(o.colsAuto)) out.colsAuto = o.colsAuto;
  if (isNumber(o.cols)) out.cols = clamp(Math.round(o.cols), 1, 60);
  if (o.mode === 'een' || o.mode === 'meer') out.mode = o.mode === 'meer' ? 'many' : 'one';
  if (isNumber(o.perImg)) out.perImg = clamp(Math.round(o.perImg), 1, 20);
  if (isNumber(o.gapCol)) out.gapCol = clamp(o.gapCol, 0, 500);
  if (isNumber(o.margin)) out.margin = clamp(o.margin, 0, 500);
  if (isNumber(o.gapBox)) out.gapBox = clamp(o.gapBox, 0, 500);
  if (isBool(o.snap)) out.snap = o.snap;
  if (isBool(o.trimTop)) out.trimTop = o.trimTop;
  if (isString(o.fmt) && (FORMATS as readonly string[]).includes(o.fmt))
    out.format = o.fmt as ImageFormat;
  // Een eigen sleutel, die de losse tool overslaat.
  if (o.pdf === true) out.format = 'pdf';
  if (isBool(o.ocr)) out.ocr = o.ocr;
  if (isNumber(o.q)) out.quality = clamp(o.q, 40, 100);
  if (isBool(o.caption)) out.caption = o.caption;
  if (isBool(o.capName)) out.captionFileName = o.capName;
  return out;
}

/** De bronvermelding uit een project (alleen velden die tekst zijn). */
export function sourceFromProject(opts: unknown): Partial<ProjectSource> {
  const o = (typeof opts === 'object' && opts !== null ? opts : {}) as Record<string, unknown>;
  const out: Partial<ProjectSource> = {};
  if (isString(o.url)) out.url = o.url;
  if (isString(o.note)) out.note = o.note;
  if (isString(o.date)) out.date = o.date;
  return out;
}

/**
 * De kaders en knippen uit een project voor een screenshot van W × H: kaders die er niet in passen
 * of geen maat hebben, vallen weg (zoals in de losse tool). `nextId` komt boven alle ids uit.
 */
export function workFromProject(
  project: ProjectData,
  W: number,
  H: number,
  nextId: number,
): { boxes: Box[]; cuts: Cut[]; autoCuts: boolean; nextId: number } {
  const boxes = project.boxes
    .map((b) => ({
      id: Number(b.id),
      x: Number(b.x),
      y: Number(b.y),
      w: Number(b.w),
      h: Number(b.h),
    }))
    .filter(
      (b) =>
        [b.id, b.x, b.y, b.w, b.h].every(Number.isFinite) &&
        b.w > 0 &&
        b.h > 0 &&
        b.x >= 0 &&
        b.y >= 0 &&
        b.x + b.w <= W &&
        b.y + b.h <= H,
    );
  const cuts = (Array.isArray(project.cuts) ? project.cuts : [])
    .map((c) => ({ id: Number(c.id), b: Number(c.b), sy: Number(c.sy) }))
    .filter((c) => [c.id, c.b, c.sy].every(Number.isFinite));
  const ids = [...boxes.map((b) => b.id), ...cuts.map((c) => c.id)];
  return {
    boxes,
    cuts,
    autoCuts: project.autoCuts !== false,
    nextId: Math.max(nextId, ...ids.map((id) => id + 1)),
  };
}
