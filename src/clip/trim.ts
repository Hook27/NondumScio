import { DIFF } from './analysis';
import type { Box, PixelSource } from './types';

/**
 * Witranden bijsnijden, zoals in pagina-knipper.html: laag voor laag pellen. Egale randen
 * (paginagrijs, dan de witte artikelkaart, …) gaan eraf tot er inhoud komt; daarna komt er een kleine
 * marge terug, alleen in de kleur die direct om de inhoud ligt. Alleen achtergrondachtige kleuren
 * worden gepeld: licht, of de kleur van de oorspronkelijke buitenrand (donkere sites). Een effen
 * gekleurde banner of de rand van een foto blijft zo staan.
 */

/** Zoveel pixels worden hooguit in één keer gelezen: het hele beeld staat nooit tegelijk klaar. */
const MAX_READ = 4e6;
/** Rijen worden per blok van (hooguit) zoveel gelezen, kolommen per strook van zoveel breed. */
const ROW_BLOCK = 64;
const COL_BLOCK = 8;

/**
 * Metingen over een gebied, pas gedaan als ze nodig zijn: per rij hoeveel pixels afwijken van de
 * eigen randpixels (links en rechts; de laagste telling telt), per kolom hetzelfde ten opzichte van
 * boven en onder, en de kleur halverwege elke rij en kolom. Een "egale" lijn is dus één effen kleur,
 * welke kleur dan ook. Bijsnijden kijkt alleen vanaf de randen naar binnen tot de eerste lijn met
 * inhoud, dus het binnenste van een groot kader wordt niet gelezen (dat kostte seconden).
 */
class Measure {
  private readonly rowCount: Int32Array;
  private readonly rowColor: Int32Array;
  private readonly colCount: Int32Array;
  private lines: {
    top: Uint8ClampedArray;
    bottom: Uint8ClampedArray;
    middle: Uint8ClampedArray;
  } | null = null;

  constructor(
    private readonly read: PixelSource,
    private readonly x0: number,
    private readonly y0: number,
    private readonly w: number,
    private readonly h: number,
  ) {
    this.rowCount = new Int32Array(h).fill(-1);
    this.rowColor = new Int32Array(h);
    this.colCount = new Int32Array(w).fill(-1);
  }

  /** Afwijkende pixels in rij `i`. */
  row(i: number): number {
    if (this.rowCount[i]! < 0) this.readRows(i);
    return this.rowCount[i]!;
  }

  /** De kleur halverwege rij `i`. */
  rowMid(i: number): number {
    if (this.rowCount[i]! < 0) this.readRows(i);
    return this.rowColor[i]!;
  }

  /** Afwijkende pixels in kolom `x`. */
  col(x: number): number {
    if (this.colCount[x]! < 0) this.readCols(x);
    return this.colCount[x]!;
  }

  /** De kleur halverwege kolom `x`. */
  colMid(x: number): number {
    const m = this.edges().middle;
    return (m[x * 4]! << 16) | (m[x * 4 + 1]! << 8) | m[x * 4 + 2]!;
  }

  /** De bovenste, onderste en middelste rij van het gebied. */
  private edges() {
    const { read, x0, y0, w, h } = this;
    this.lines ??= {
      top: read(x0, y0, w, 1).slice(),
      bottom: read(x0, y0 + h - 1, w, 1).slice(),
      middle: read(x0, y0 + (h >> 1), w, 1).slice(),
    };
    return this.lines;
  }

  /** Meet het blok rijen waar rij `i` in valt. */
  private readRows(i: number) {
    const { w } = this;
    const size = Math.max(1, Math.min(ROW_BLOCK, Math.floor(MAX_READ / w)));
    const from = i - (i % size);
    const n = Math.min(size, this.h - from);
    const d = this.read(this.x0, this.y0 + from, w, n);
    const mx = (w >> 1) * 4;
    for (let r = 0; r < n; r++) {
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
      for (let k = s; k <= en; k += 4) {
        const a = d[k]!,
          g = d[k + 1]!,
          b = d[k + 2]!;
        if (Math.abs(a - R1) + Math.abs(g - G1) + Math.abs(b - B1) > DIFF) n1++;
        if (Math.abs(a - R2) + Math.abs(g - G2) + Math.abs(b - B2) > DIFF) n2++;
      }
      this.rowCount[from + r] = Math.min(n1, n2);
      this.rowColor[from + r] = (d[s + mx]! << 16) | (d[s + mx + 1]! << 8) | d[s + mx + 2]!;
    }
  }

  /** Meet de strook kolommen waar kolom `x` in valt, over de hele hoogte (in brokken). */
  private readCols(x: number) {
    const { top, bottom } = this.edges();
    const from = x - (x % COL_BLOCK);
    const n = Math.min(COL_BLOCK, this.w - from);
    const colTop = new Uint32Array(n);
    const colBottom = new Uint32Array(n);
    const chunk = Math.max(1, Math.floor(MAX_READ / n));
    for (let r0 = 0; r0 < this.h; r0 += chunk) {
      const ch = Math.min(chunk, this.h - r0);
      const d = this.read(this.x0 + from, this.y0 + r0, n, ch);
      for (let r = 0; r < ch; r++) {
        for (let c = 0; c < n; c++) {
          const i = (r * n + c) * 4;
          const j = (from + c) * 4;
          const a = d[i]!,
            g = d[i + 1]!,
            b = d[i + 2]!;
          if (Math.abs(a - top[j]!) + Math.abs(g - top[j + 1]!) + Math.abs(b - top[j + 2]!) > DIFF)
            colTop[c]!++;
          if (
            Math.abs(a - bottom[j]!) + Math.abs(g - bottom[j + 1]!) + Math.abs(b - bottom[j + 2]!) >
            DIFF
          )
            colBottom[c]!++;
        }
      }
    }
    for (let c = 0; c < n; c++) this.colCount[from + c] = Math.min(colTop[c]!, colBottom[c]!);
  }
}

/** De helderheid van een kleur (0–255). */
const luminance = (p: number) => 0.299 * (p >> 16) + 0.587 * ((p >> 8) & 255) + 0.114 * (p & 255);

/** Lijken twee kleuren op elkaar (binnen dezelfde marge als bij het meten)? */
const close = (p: number, q: number) =>
  Math.abs((p >> 16) - (q >> 16)) +
    Math.abs(((p >> 8) & 255) - ((q >> 8) & 255)) +
    Math.abs((p & 255) - (q & 255)) <=
  DIFF;

/** Zoveel pixels marge komen er hooguit terug om de inhoud. */
const PAD = 8;

/**
 * Het bijgesneden kader, of `null` als er niets bij te snijden is. Het kader houdt zijn id; het
 * blijft binnen het oude kader.
 */
export function trimBox(read: PixelSource, b: Box): Box | null {
  let x0 = b.x;
  let y0 = b.y;
  let w = b.w;
  let h = b.h;
  let edge: number[] | null = null;
  for (let round = 0; round < 8; round++) {
    if (w < 3 || h < 3) break;
    const P = new Measure(read, x0, y0, w, h);
    const tr = Math.max(1, Math.round(w * 0.003));
    const tc = Math.max(1, Math.round(h * 0.002));
    edge ??= [P.colMid(0), P.colMid(w - 1), P.rowMid(0), P.rowMid(h - 1)];
    const outer = edge;
    const backgroundLike = (p: number) => luminance(p) > 170 || outer.some((q) => close(p, q));
    const rowEven = (i: number) => P.row(i) <= tr && backgroundLike(P.rowMid(i));
    const colEven = (i: number) => P.col(i) <= tc && backgroundLike(P.colMid(i));
    let t = 0;
    while (t < h && rowEven(t)) t++;
    let l = 0;
    while (l < w && colEven(l)) l++;
    if (t >= h || l >= w) break;
    let bt = h - 1;
    while (bt > t && rowEven(bt)) bt--;
    let r = w - 1;
    while (r > l && colEven(r)) r--;
    if (t === 0 && l === 0 && bt === h - 1 && r === w - 1) break;
    x0 += l;
    y0 += t;
    w = r - l + 1;
    h = bt - t + 1;
  }
  // Marge terug (hooguit PAD px), alleen over egale lijnen in de kleur die aan de inhoud grenst.
  const ex0 = Math.max(b.x, x0 - PAD);
  const ey0 = Math.max(b.y, y0 - PAD);
  const ex1 = Math.min(b.x + b.w, x0 + w + PAD);
  const ey1 = Math.min(b.y + b.h, y0 + h + PAD);
  const ew = ex1 - ex0;
  const eh = ey1 - ey0;
  let nl = x0 - ex0;
  let nr = nl + w;
  let nt = y0 - ey0;
  let nb = nt + h;
  if (ew >= 3 && eh >= 3 && (nl || nt || nr < ew || nb < eh)) {
    const E = new Measure(read, ex0, ey0, ew, eh);
    const tr = Math.max(1, Math.round(ew * 0.003)) + 2 * PAD;
    const tc = Math.max(1, Math.round(eh * 0.002)) + 2 * PAD;
    if (nl > 0) {
      const ref = E.colMid(nl - 1);
      while (nl > 0 && E.col(nl - 1) <= tc && close(E.colMid(nl - 1), ref)) nl--;
    }
    if (nr < ew) {
      const ref = E.colMid(nr);
      while (nr < ew && E.col(nr) <= tc && close(E.colMid(nr), ref)) nr++;
    }
    if (nt > 0) {
      const ref = E.rowMid(nt - 1);
      while (nt > 0 && E.row(nt - 1) <= tr && close(E.rowMid(nt - 1), ref)) nt--;
    }
    if (nb < eh) {
      const ref = E.rowMid(nb);
      while (nb < eh && E.row(nb) <= tr && close(E.rowMid(nb), ref)) nb++;
    }
  }
  const next: Box = { id: b.id, x: ex0 + nl, y: ey0 + nt, w: nr - nl, h: nb - nt };
  if (next.x === b.x && next.y === b.y && next.w === b.w && next.h === b.h) return null;
  return next;
}
