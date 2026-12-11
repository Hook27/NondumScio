import type { CaptionBlock } from './caption';
import type {
  Box,
  ClipOptions,
  Column,
  Cut,
  Layout,
  OutputImage,
  PixelSource,
  Strip,
} from './types';

/**
 * De rekenkern van de knipper, overgenomen uit de losse pagina-knipper.html: witregels zoeken,
 * knippen plaatsen en de kolommen opmaken. Zonder weergave; de pixels komen uit een `PixelSource`.
 */

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Hoeveel een pixel (|ΔR|+|ΔG|+|ΔB|) van de randpixel mag afwijken om nog "achtergrond" te zijn. */
export const DIFF = 48;
const UNKNOWN = 65535;

/**
 * Per rij: hoeveel pixels afwijken van de linker- én van de rechterrandpixel; de laagste telling
 * telt, zodat het ook op gekleurde banden werkt. Per horizontale reep (x, breedte) één lijst over de
 * hele beeldhoogte: alleen rijen die nog niet bekend zijn worden gemeten, dus een boven- of onderrand
 * verslepen kost alleen het nieuwe stuk. De pixels komen in brokken (hooguit 4 miljoen pixels): het
 * hele beeld staat nooit tegelijk in het geheugen.
 */
export class RowProfiles {
  private readonly cache = new Map<string, Uint16Array>();

  constructor(
    private readonly read: PixelSource,
    private readonly height: number,
  ) {}

  /** De telling per rij van het kader (rij 0 = bovenkant van het kader). */
  profile(box: Box): Uint16Array {
    const key = `${box.x},${box.w}`;
    let full = this.cache.get(key);
    if (!full) {
      if (this.cache.size > 60) this.cache.clear();
      full = new Uint16Array(this.height).fill(UNKNOWN);
      this.cache.set(key, full);
    }
    const w = box.w;
    const chunk = Math.max(32, Math.min(2048, Math.floor(4e6 / w)));
    const end = box.y + box.h;
    let y = box.y;
    while (y < end) {
      if (full[y] !== UNKNOWN) {
        y++;
        continue;
      }
      let e = y;
      while (e < end && full[e] === UNKNOWN && e - y < chunk) e++;
      const rows = e - y;
      const d = this.read(box.x, y, w, rows);
      for (let r = 0; r < rows; r++) {
        const s = r * w * 4;
        const en = s + (w - 1) * 4;
        const R1 = d[s]!,
          G1 = d[s + 1]!,
          B1 = d[s + 2]!;
        const R2 = d[en]!,
          G2 = d[en + 1]!,
          B2 = d[en + 2]!;
        let n1 = 0;
        let n2 = 0;
        // Elke tweede pixel volstaat om witregels te vinden (screenshots zijn meestal 2× scherp).
        for (let i = s; i <= en; i += 8) {
          const r_ = d[i]!,
            g_ = d[i + 1]!,
            b_ = d[i + 2]!;
          if (Math.abs(r_ - R1) + Math.abs(g_ - G1) + Math.abs(b_ - B1) > DIFF) n1++;
          if (Math.abs(r_ - R2) + Math.abs(g_ - G2) + Math.abs(b_ - B2) > DIFF) n2++;
        }
        full[y + r] = Math.min(UNKNOWN - 1, 2 * n1, 2 * n2);
      }
      y = e;
    }
    return full.subarray(box.y, end);
  }
}

/** De strook: alle kaders onder elkaar (in lijstvolgorde) met `gap` witruimte ertussen. */
export function makeStrip(boxes: readonly Box[], gap: number, profiles: RowProfiles): Strip | null {
  if (boxes.length === 0) return null;
  const space = Math.max(0, Math.round(gap || 0));
  const minX = Math.min(...boxes.map((b) => b.x));
  const maxX = Math.max(...boxes.map((b) => b.x + b.w));
  const segs: Strip['segs'] = [];
  let y = 0;
  boxes.forEach((b, i) => {
    if (i) y += space;
    segs.push({ b, s0: y, s1: y + b.h });
    y += b.h;
  });
  const blank = new Uint8Array(y).fill(1);
  for (const s of segs) {
    const profile = profiles.profile(s.b);
    const tolerance = Math.max(2, Math.round(s.b.w * 0.004));
    for (let i = 0; i < s.b.h; i++) blank[s.s0 + i] = profile[i]! <= tolerance ? 1 : 0;
  }
  return { minX, W: maxX - minX, H: y, segs, blank, seams: segs.slice(1).map((s) => s.s0) };
}

/** Een sleutel voor de strook: verandert als een kader of de ruimte ertussen verandert. */
export function stripKey(boxes: readonly Box[], gap: number): string {
  return `${boxes.map((b) => `${b.id}:${b.x},${b.y},${b.w},${b.h}`).join('|')}#${gap}`;
}

/** Waar een knip in de strook staat, of `null` als zijn kader er niet meer is. */
export function toStrip(strip: Strip, cut: Cut): number | null {
  const s = strip.segs.find((seg) => seg.b.id === cut.b);
  if (!s) return null;
  return s.s0 + clamp(cut.sy - s.b.y, 0, s.b.h);
}

/** Het kader en de bronhoogte bij een plek in de strook (in de ruimte tussen kaders: het volgende). */
export function fromStrip(strip: Strip, p: number): { b: Box; sy: number } {
  for (const s of strip.segs) {
    if (p < s.s0) return { b: s.b, sy: s.b.y };
    if (p <= s.s1) return { b: s.b, sy: s.b.y + (p - s.s0) };
  }
  const last = strip.segs[strip.segs.length - 1]!;
  return { b: last.b, sy: last.b.y + last.b.h };
}

/** De knippen in de volgorde van de strook: eerst op kader, dan van boven naar onder. */
export function sortedCuts(boxes: readonly Box[], cuts: readonly Cut[]): Cut[] {
  const index = new Map(boxes.map((b, i) => [b.id, i]));
  return cuts
    .filter((c) => index.has(c.b))
    .sort((a, b) => index.get(a.b)! - index.get(b.b)! || a.sy - b.sy);
}

/**
 * Zoekt rond `t` (binnen `R`) de beste witregel in de strook. Brede witruimtes en de naden tussen
 * kaders hebben de voorkeur; zonder witregel blijft het `t`.
 */
export function snapStrip(strip: Strip, t: number, R: number): number {
  const H = strip.H;
  const bl = strip.blank;
  const lo = Math.max(1, Math.floor(t - R));
  const hi = Math.min(H - 1, Math.ceil(t + R));
  let best: number | null = null;
  let bestCost = Infinity;
  for (let i = lo; i <= hi; i++) {
    if (!bl[i]) continue;
    let a = i;
    while (a > 0 && bl[a - 1] && i - a < 3000) a--;
    let e = i;
    while (e < H && bl[e]) e++;
    const len = e - a;
    // Een korte witruimte: in het midden. Een lange: zo dicht mogelijk bij t, met 20 px afstand.
    const p = len < 40 ? Math.round((a + e) / 2) : clamp(Math.round(t), a + 20, e - 20);
    const cost = Math.abs(p - t) - Math.min(len, 60) * 0.75 + (len < 3 ? R * 0.25 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = p;
    }
    i = e;
  }
  for (const s of strip.seams) {
    if (s < lo || s > hi) continue;
    const cost = Math.abs(s - t) - 60;
    if (cost < bestCost) {
      bestCost = cost;
      best = s;
    }
  }
  return best ?? Math.round(t);
}

/** Een knip die je zelf zet of versleept, uitgelijnd op de dichtstbijzijnde goede witregel. */
export function snapSourceY(strip: Strip, box: Box, y: number, R: number): { b: Box; sy: number } {
  const s = strip.segs.find((seg) => seg.b.id === box.id);
  if (!s) return { b: box, sy: Math.round(y) };
  return fromStrip(strip, snapStrip(strip, s.s0 + (y - box.y), Math.max(4, R)));
}

/** Hoeveel kolommen: zelf gekozen, of uitgerekend uit de gewenste verhouding. */
export function columnCount(strip: Strip, o: ClipOptions): number {
  if (!o.colsAuto) return clamp(Math.round(o.cols || 1), 1, 60);
  const W = strip.W;
  const H = strip.H;
  const g = o.gapCol || 0;
  const m = o.margin || 0;
  const r = o.ratio || 1.4142;
  if (o.mode === 'many') {
    // De kolomhoogte volgt uit de verhouding van één afbeelding met `perImg` kolommen.
    const k = Math.max(1, o.perImg || 1);
    const colH = Math.max(200, (k * W + (k - 1) * g + 2 * m) / r - 2 * m);
    return clamp(Math.max(1, Math.round(H / colH / k)) * k, 1, 60);
  }
  let best = 1;
  let bestError = Infinity;
  for (let n = 1; n <= 60; n++) {
    const w = n * W + (n - 1) * g + 2 * m;
    const h = (H / n) * 1.04 + 2 * m;
    const error = Math.abs(Math.log(w / h / r));
    if (error < bestError) {
      bestError = error;
      best = n;
    }
  }
  return best;
}

/**
 * Zet de knippen automatisch: één voor één, steeds het doel = vorige + wat er over is gedeeld door
 * de kolommen die er nog komen (dat voorkomt een scheve verdeling), en dan op een witregel.
 */
export function autoCuts(strip: Strip, o: ClipOptions, nextId: number): Cut[] {
  const n = columnCount(strip, o);
  const R = (strip.H / n) * 0.15;
  const out: number[] = [];
  let prev = 0;
  for (let k = 1; k < n; k++) {
    const t = prev + (strip.H - prev) / (n - k + 1);
    const p = o.snap ? snapStrip(strip, t, R) : Math.round(t);
    if (p <= prev + 10 || p >= strip.H - 10) continue;
    out.push(p);
    prev = p;
  }
  return out.map((p, i) => {
    const s = fromStrip(strip, p);
    return { id: nextId + i, b: s.b.id, sy: s.sy };
  });
}

/** Zoveel tekstregels moeten er minstens zijn om van een gewone regelhoogte te spreken. */
const MIN_LINES = 5;

/**
 * De gewone hoogte van een tekstregel in de screenshot (beeldpunten): de mediaan van de stukken
 * tussen twee witregels van 3 tot 200 px. Koppen zijn er te weinig om mee te tellen, foto's en grote
 * vlakken vallen buiten de grens. `null` als er te weinig tekst is (bijvoorbeeld alleen een foto).
 */
export function lineHeight(strip: Strip): number | null {
  const runs: number[] = [];
  let start = -1;
  for (let i = 0; i <= strip.H; i++) {
    const ink = i < strip.H && !strip.blank[i];
    if (ink && start < 0) start = i;
    if (!ink && start >= 0) {
      const length = i - start;
      if (length >= 3 && length <= 200) runs.push(length);
      start = -1;
    }
  }
  if (runs.length < MIN_LINES) return null;
  runs.sort((a, b) => a - b);
  return runs[runs.length >> 1]!;
}

/** Knippen waarvan het kader weg is, of die buiten hun kader vallen, gaan weg. */
export function keepValidCuts(boxes: readonly Box[], cuts: readonly Cut[]): Cut[] {
  return cuts.filter((c) => {
    const b = boxes.find((box) => box.id === c.b);
    return b !== undefined && c.sy >= b.y && c.sy <= b.y + b.h;
  });
}

/** De kolommen: de strook geknipt bij elke knip, eventueel zonder lege rijen boven en onder. */
export function columnsOf(
  strip: Strip,
  boxes: readonly Box[],
  cuts: readonly Cut[],
  trimTop: boolean,
): Column[] {
  const places = sortedCuts(boxes, cuts)
    .map((c) => toStrip(strip, c))
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  const bounds = [0, ...places, strip.H];
  const cols: Column[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    let a = bounds[i]!;
    let b = bounds[i + 1]!;
    if (trimTop) {
      while (a < b && strip.blank[a]) a++;
      while (b > a && strip.blank[b - 1]) b--;
    }
    if (b - a >= 1) cols.push({ a, b });
  }
  return cols;
}

/**
 * De opmaak van de uitvoer. Alle afbeeldingen even groot: breedte voor `per` kolommen, hoogte van
 * de langste kolom overal; minder of kortere kolommen worden met wit aangevuld. Met `caption` komt
 * er een bronvermelding onder (`caption` maakt het blok voor afbeelding i van n, bij breedte w).
 * Met een exacte verhouding: te breed → wit onder de kolommen (de bronvermelding blijft onderaan);
 * te hoog → wit links en rechts, de inhoud in het midden.
 */
export function makeLayout(
  strip: Strip,
  boxes: readonly Box[],
  cuts: readonly Cut[],
  o: ClipOptions,
  caption?: (w: number, index: number, count: number) => CaptionBlock,
): Layout | null {
  const cols = columnsOf(strip, boxes, cuts, o.trimTop);
  if (cols.length === 0) return null;
  const per = o.mode === 'many' ? Math.max(1, Math.round(o.perImg || 1)) : cols.length;
  const groups: Column[][] = [];
  for (let i = 0; i < cols.length; i += per) groups.push(cols.slice(i, i + per));
  const g = Math.max(0, o.gapCol || 0);
  const m = Math.max(0, o.margin || 0);
  const w = per * strip.W + (per - 1) * g + 2 * m;
  const ch = Math.max(...cols.map((c) => c.b - c.a));
  const caps = groups.map((_, i) => (o.caption && caption ? caption(w, i, groups.length) : null));
  const capH = Math.max(0, ...caps.map((c) => (c ? c.h : 0)));
  let W = w;
  let H = ch + 2 * m + capH;
  let ox = 0;
  if (o.exactRatio) {
    const r = o.ratio || 1.4142;
    if (W / H > r) H = Math.round(W / r);
    else if (W / H < r) {
      W = Math.round(H * r);
      ox = Math.round((W - w) / 2);
    }
  }
  const capY = H - m - capH;
  const imgs: OutputImage[] = groups.map((group, i) => ({
    cols: group,
    w: W,
    h: H,
    ch,
    ox,
    cap: caps[i] ?? null,
    capY,
  }));
  return { strip, cols, imgs, g, m };
}

/** Grenzen van een canvas in de browser. */
export const MAX_SIDE = 32767;
export const MAX_AREA = 268435456;
export const MAX_WEBP = 16383;

/** Waarom een afbeelding van deze maat niet kan, of `null` als hij kan. */
export type SizeProblem = 'side' | 'area' | 'webp' | null;

export function sizeProblem(w: number, h: number, format: ClipOptions['format']): SizeProblem {
  if (w > MAX_SIDE || h > MAX_SIDE) return 'side';
  if (w * h > MAX_AREA) return 'area';
  if (format === 'webp' && (w > MAX_WEBP || h > MAX_WEBP)) return 'webp';
  return null;
}

/**
 * Welke stukken van de bron in een kolom komen: per kader het deel dat in de kolom valt, met de
 * plaats in de afbeelding (zonder schaal). `dx` en `dy` zijn de linkerbovenhoek in de afbeelding.
 */
export type Piece = { sx: number; sy: number; sw: number; sh: number; dx: number; dy: number };

export function piecesOf(layout: Layout, image: OutputImage): Piece[] {
  const { strip, g, m } = layout;
  const pieces: Piece[] = [];
  image.cols.forEach((col, ci) => {
    const ox = image.ox + m + ci * (strip.W + g);
    for (const s of strip.segs) {
      const a = Math.max(col.a, s.s0);
      const b = Math.min(col.b, s.s1);
      if (b <= a) continue;
      pieces.push({
        sx: s.b.x,
        sy: s.b.y + (a - s.s0),
        sw: s.b.w,
        sh: b - a,
        dx: ox + (s.b.x - strip.minX),
        dy: m + (a - col.a),
      });
    }
  });
  return pieces;
}
