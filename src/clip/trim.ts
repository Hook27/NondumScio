import { DIFF } from './analysis';
import type { Box, PixelSource } from './types';

/**
 * Witranden bijsnijden, zoals in pagina-knipper.html: laag voor laag pellen. Egale randen
 * (paginagrijs, dan de witte artikelkaart, …) gaan eraf tot er inhoud komt; daarna komt er een kleine
 * marge terug, alleen in de kleur die direct om de inhoud ligt. Alleen achtergrondachtige kleuren
 * worden gepeld: licht, of de kleur van de oorspronkelijke buitenrand (donkere sites). Een effen
 * gekleurde banner of de rand van een foto blijft zo staan.
 */

/**
 * Eén meting over een gebied: per rij en per kolom hoeveel pixels afwijken van de eigen randpixels
 * (rij: links en rechts, kolom: boven en onder; de laagste telling telt), plus de kleur halverwege
 * elke rij en kolom. Een "egale" lijn is dus één effen kleur, welke kleur dan ook.
 */
function measure(read: PixelSource, x0: number, y0: number, w: number, h: number) {
  const chunk = Math.max(32, Math.min(2048, Math.floor(4e6 / w)));
  const line = (y: number) => read(x0, y, w, 1).slice();
  const top = line(y0);
  const bottom = line(y0 + h - 1);
  const middle = line(y0 + (h >> 1));
  const rows = new Uint32Array(h);
  const colTop = new Uint32Array(w);
  const colBottom = new Uint32Array(w);
  const rowMid = new Uint32Array(h);
  const mx = (w >> 1) * 4;
  for (let r0 = 0; r0 < h; r0 += chunk) {
    const ch = Math.min(chunk, h - r0);
    const d = read(x0, y0 + r0, w, ch);
    for (let r = 0; r < ch; r++) {
      const s = r * w * 4;
      const en = s + (w - 1) * 4;
      const R1 = d[s]!,
        G1 = d[s + 1]!,
        B1 = d[s + 2]!;
      const R2 = d[en]!,
        G2 = d[en + 1]!,
        B2 = d[en + 2]!;
      rowMid[r0 + r] = (d[s + mx]! << 16) | (d[s + mx + 1]! << 8) | d[s + mx + 2]!;
      let n1 = 0;
      let n2 = 0;
      for (let x = 0, i = s, j = 0; x < w; x++, i += 4, j += 4) {
        const a = d[i]!,
          g = d[i + 1]!,
          b = d[i + 2]!;
        if (Math.abs(a - R1) + Math.abs(g - G1) + Math.abs(b - B1) > DIFF) n1++;
        if (Math.abs(a - R2) + Math.abs(g - G2) + Math.abs(b - B2) > DIFF) n2++;
        if (Math.abs(a - top[j]!) + Math.abs(g - top[j + 1]!) + Math.abs(b - top[j + 2]!) > DIFF)
          colTop[x]!++;
        if (
          Math.abs(a - bottom[j]!) + Math.abs(g - bottom[j + 1]!) + Math.abs(b - bottom[j + 2]!) >
          DIFF
        )
          colBottom[x]!++;
      }
      rows[r0 + r] = Math.min(n1, n2);
    }
  }
  const cols = new Uint32Array(w);
  const colMid = new Uint32Array(w);
  for (let x = 0; x < w; x++) {
    cols[x] = Math.min(colTop[x]!, colBottom[x]!);
    colMid[x] = (middle[x * 4]! << 16) | (middle[x * 4 + 1]! << 8) | middle[x * 4 + 2]!;
  }
  return { rows, cols, rowMid, colMid };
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
    const P = measure(read, x0, y0, w, h);
    const tr = Math.max(1, Math.round(w * 0.003));
    const tc = Math.max(1, Math.round(h * 0.002));
    edge ??= [P.colMid[0]!, P.colMid[w - 1]!, P.rowMid[0]!, P.rowMid[h - 1]!];
    const outer = edge;
    const backgroundLike = (p: number) => luminance(p) > 170 || outer.some((q) => close(p, q));
    const rowEven = (i: number) => P.rows[i]! <= tr && backgroundLike(P.rowMid[i]!);
    const colEven = (i: number) => P.cols[i]! <= tc && backgroundLike(P.colMid[i]!);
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
    const E = measure(read, ex0, ey0, ew, eh);
    const tr = Math.max(1, Math.round(ew * 0.003)) + 2 * PAD;
    const tc = Math.max(1, Math.round(eh * 0.002)) + 2 * PAD;
    if (nl > 0) {
      const ref = E.colMid[nl - 1]!;
      while (nl > 0 && E.cols[nl - 1]! <= tc && close(E.colMid[nl - 1]!, ref)) nl--;
    }
    if (nr < ew) {
      const ref = E.colMid[nr]!;
      while (nr < ew && E.cols[nr]! <= tc && close(E.colMid[nr]!, ref)) nr++;
    }
    if (nt > 0) {
      const ref = E.rowMid[nt - 1]!;
      while (nt > 0 && E.rows[nt - 1]! <= tr && close(E.rowMid[nt - 1]!, ref)) nt--;
    }
    if (nb < eh) {
      const ref = E.rowMid[nb]!;
      while (nb < eh && E.rows[nb]! <= tr && close(E.rowMid[nb]!, ref)) nb++;
    }
  }
  const next: Box = { id: b.id, x: ex0 + nl, y: ey0 + nt, w: nr - nl, h: nb - nt };
  if (next.x === b.x && next.y === b.y && next.w === b.w && next.h === b.h) return null;
  return next;
}
