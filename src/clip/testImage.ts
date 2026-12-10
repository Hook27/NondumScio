import type { PixelSource } from './types';

/**
 * Een nagemaakte screenshot voor de unit-tests: wit, met zwarte "tekstregels" en eventueel grijze
 * banden op gekozen rijen. De tekst staat niet tot aan de randen, zoals op een echte pagina.
 */
export type FakeRows = {
  /** Rijen [van, tot) met tekst (zwarte blokjes, niet tegen de rand). */
  text?: readonly [number, number][];
  /** Rijen [van, tot) die helemaal effen grijs zijn (een gekleurde band). */
  bands?: readonly [number, number][];
  /** Een donkere strook van 4 px langs de linkerrand, over de hele hoogte (zoals een zijbalk). */
  darkLeft?: boolean;
};

export function fakeImage(
  W: number,

  rows: FakeRows,
): { read: PixelSource; reads: () => number; rowsRead: () => number } {
  let reads = 0;
  let rowsRead = 0;
  const inside = (ranges: readonly [number, number][] | undefined, y: number) =>
    (ranges ?? []).some(([a, b]) => y >= a && y < b);
  const read: PixelSource = (x, y, w, h) => {
    reads++;
    rowsRead += h;
    const out = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r++) {
      const yy = y + r;
      const band = inside(rows.bands, yy);
      const text = inside(rows.text, yy);
      for (let c = 0; c < w; c++) {
        const xx = x + c;
        let v = band ? 200 : 255;
        // Tekst: zwarte stukjes van 6 px met 2 px ertussen, met 10 % marge links en rechts.
        if (text && xx > W * 0.1 && xx < W * 0.9 && xx % 8 < 6) v = 0;
        if (rows.darkLeft && xx < 4) v = 40;
        const i = (r * w + c) * 4;
        out[i] = v;
        out[i + 1] = v;
        out[i + 2] = v;
        out[i + 3] = 255;
      }
    }
    return out;
  };
  return { read, reads: () => reads, rowsRead: () => rowsRead };
}

/** Tekstregels van `line` px hoog met `space` px wit ertussen, van `from` tot `to`. */
export function lines(from: number, to: number, line = 20, space = 10): [number, number][] {
  const out: [number, number][] = [];
  for (let y = from; y + line <= to; y += line + space) out.push([y, y + line]);
  return out;
}

/** Een nagemaakte screenshot waarbij `paint` de kleur [r, g, b] van elke pixel geeft. */
export function paintedImage(
  paint: (x: number, y: number) => readonly [number, number, number],
): PixelSource {
  return (x, y, w, h) => {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        const [R, G, B] = paint(x + c, y + r);
        const i = (r * w + c) * 4;
        out[i] = R;
        out[i + 1] = G;
        out[i + 2] = B;
        out[i + 3] = 255;
      }
    }
    return out;
  };
}
