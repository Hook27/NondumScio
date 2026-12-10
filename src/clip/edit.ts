import type { Box, Cut } from './types';

/**
 * Bewerkingen op de kaders en knippen, zonder weergave. Elke functie geeft nieuwe lijsten terug en
 * laat de oude ongemoeid (dat maakt ongedaan maken eenvoudig).
 */

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Een rechthoek uit twee hoekpunten, in welke richting er ook gesleept is. */
export function normRect(
  a: { x: number; y: number },
  b: { x: number; y: number },
): { x: number; y: number; w: number; h: number } {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

/**
 * Voegt een kader toe op zijn plaats van boven naar onder (bij gelijke hoogte van links naar
 * rechts), zodat de plakvolgorde de leesvolgorde volgt. Geeft de nieuwe lijst en de plaats.
 */
export function addBox(boxes: readonly Box[], box: Box): { boxes: Box[]; index: number } {
  let index = boxes.findIndex((b) => b.y > box.y || (b.y === box.y && b.x > box.x));
  if (index < 0) index = boxes.length;
  return { boxes: [...boxes.slice(0, index), box, ...boxes.slice(index)], index };
}

/**
 * Een strook weglaten: elk kader dat hij raakt, wordt in tweeën gedeeld en de strook valt weg.
 * Stukjes van minder dan 4 px vervallen. Het bovenste deel houdt de id; is er geen bovenste deel,
 * dan krijgt het onderste de id (zo blijft een gekozen kader gekozen). `hit` = 0: niets geraakt.
 */
export function cutOutStrip(
  boxes: readonly Box[],
  r: { x: number; y: number; w: number; h: number },
  nextId: number,
): { boxes: Box[]; hit: number; nextId: number } {
  const out: Box[] = [];
  let hit = 0;
  let id = nextId;
  for (const b of boxes) {
    const overlapX = r.x < b.x + b.w && r.x + r.w > b.x;
    const overlapY = r.y < b.y + b.h && r.y + r.h > b.y;
    if (!(overlapX && overlapY)) {
      out.push(b);
      continue;
    }
    hit++;
    const top: Box = { ...b, h: Math.round(r.y - b.y) };
    const bottom: Box = {
      ...b,
      id: id++,
      y: Math.round(r.y + r.h),
      h: Math.round(b.y + b.h - (r.y + r.h)),
    };
    if (top.h >= 4) out.push(top);
    else bottom.id = b.id;
    if (bottom.h >= 4) out.push(bottom);
  }
  return { boxes: out, hit, nextId: id };
}

/** Verplaatst een kader binnen het beeld; zijn knippen schuiven mee. */
export function moveBox(
  boxes: readonly Box[],
  cuts: readonly Cut[],
  id: number,
  x: number,
  y: number,
  size: { W: number; H: number },
): { boxes: Box[]; cuts: Cut[] } {
  const old = boxes.find((b) => b.id === id);
  if (!old) return { boxes: [...boxes], cuts: [...cuts] };
  const nx = Math.round(clamp(x, 0, size.W - old.w));
  const ny = Math.round(clamp(y, 0, size.H - old.h));
  const dy = ny - old.y;
  return {
    boxes: boxes.map((b) => (b.id === id ? { ...b, x: nx, y: ny } : b)),
    cuts: cuts.map((c) => (c.b === id ? { ...c, sy: c.sy + dy } : c)),
  };
}

/** Welke rand of hoek: een combinatie van n/s en w/e, bijvoorbeeld "nw" of "e". */
export type Handle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

/**
 * Een kader groter of kleiner maken door aan een rand of hoek te slepen, vanaf de stand `o` met
 * verschuiving (dx, dy). Een kader blijft minstens 8 px en binnen het beeld.
 */
export function resizeBox(
  o: Box,
  handle: Handle,
  dx: number,
  dy: number,
  size: { W: number; H: number },
): Box {
  let l = o.x;
  let t = o.y;
  let r = o.x + o.w;
  let b = o.y + o.h;
  if (handle.includes('w')) l = clamp(o.x + dx, 0, r - 8);
  if (handle.includes('e')) r = clamp(o.x + o.w + dx, l + 8, size.W);
  if (handle.includes('n')) t = clamp(o.y + dy, 0, b - 8);
  if (handle.includes('s')) b = clamp(o.y + o.h + dy, t + 8, size.H);
  return {
    id: o.id,
    x: Math.round(l),
    y: Math.round(t),
    w: Math.round(r - l),
    h: Math.round(b - t),
  };
}

/**
 * Welke rand of hoek van het kader bij punt p ligt (binnen `t` bronpixels), of '' als geen. Hoeken
 * zijn iets ruimer te pakken.
 */
export function edgeOf(b: Box, p: { x: number; y: number }, t: number): Handle | '' {
  if (p.x < b.x - t || p.x > b.x + b.w + t || p.y < b.y - t || p.y > b.y + b.h + t) return '';
  const tc = t * 1.6;
  let v = '';
  let h = '';
  if (Math.abs(p.y - b.y) <= t) v = 'n';
  else if (Math.abs(p.y - (b.y + b.h)) <= t) v = 's';
  if (Math.abs(p.x - b.x) <= t) h = 'w';
  else if (Math.abs(p.x - (b.x + b.w)) <= t) h = 'e';
  if (v && !h) {
    if (Math.abs(p.x - b.x) <= tc) h = 'w';
    else if (Math.abs(p.x - (b.x + b.w)) <= tc) h = 'e';
  }
  if (h && !v) {
    if (Math.abs(p.y - b.y) <= tc) v = 'n';
    else if (Math.abs(p.y - (b.y + b.h)) <= tc) v = 's';
  }
  return (v + h) as Handle | '';
}

/** Het bovenste kader op punt p (het laatst getekende ligt bovenop). */
export function boxAt(boxes: readonly Box[], p: { x: number; y: number }): Box | null {
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i]!;
    if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return b;
  }
  return null;
}

/**
 * Een rand of hoek onder punt p: eerst van het gekozen kader, dan van de andere (die iets krapper,
 * zodat het gekozen kader voorgaat).
 */
export function handleAt(
  boxes: readonly Box[],
  selected: number | null,
  p: { x: number; y: number },
  t: number,
): { b: Box; handle: Handle } | null {
  const sel = boxes.find((b) => b.id === selected);
  if (sel) {
    const handle = edgeOf(sel, p, t);
    if (handle) return { b: sel, handle };
  }
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i]!;
    if (b === sel) continue;
    const handle = edgeOf(b, p, t * 0.75);
    if (handle) return { b, handle };
  }
  return null;
}

/** De knip op of vlak bij punt p (binnen `t` bronpixels in de hoogte, ook op het label rechts). */
export function cutAt(
  boxes: readonly Box[],
  cuts: readonly Cut[],
  p: { x: number; y: number },
  t: number,
): Cut | null {
  for (const c of cuts) {
    const b = boxes.find((box) => box.id === c.b);
    if (!b) continue;
    if (p.x >= b.x - 16 * t && p.x <= b.x + b.w + 6 * t && Math.abs(p.y - c.sy) <= t) return c;
  }
  return null;
}

/** Zet kader `index` één plaats omhoog (-1) of omlaag (+1) in de plakvolgorde. */
export function swapBox(boxes: readonly Box[], index: number, step: -1 | 1): Box[] {
  const j = index + step;
  if (index < 0 || j < 0 || index >= boxes.length || j >= boxes.length) return [...boxes];
  const out = [...boxes];
  [out[index], out[j]] = [out[j]!, out[index]!];
  return out;
}

/** De rechthoek om alle kaders, of `null` zonder kaders. */
export function boundsOf(
  boxes: readonly Box[],
): { x: number; y: number; w: number; h: number } | null {
  if (boxes.length === 0) return null;
  const x0 = Math.min(...boxes.map((b) => b.x));
  const y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.w));
  const y1 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
