import { MAX_AREA, MAX_SIDE, piecesOf } from './analysis';
import { FORMATS } from './names';
import type { Measure } from './caption';
import type { ImageFormat, Layout, OutputImage } from './types';

/**
 * Tekent afbeelding `index` van de opmaak op een nieuw canvas, op schaal `scale`. Elk stuk gaat
 * rechtstreeks van de screenshot naar zijn plek (afgerond per stuk, zodat er geen naden ontstaan).
 * Geeft `null` als het canvas te groot zou worden voor de browser.
 */
export function renderImage(
  source: CanvasImageSource,
  layout: Layout,
  index: number,
  scale: number,
): HTMLCanvasElement | null {
  const image = layout.imgs[index];
  if (!image) return null;
  const cw = Math.max(1, Math.round(image.w * scale));
  const ch = Math.max(1, Math.round(image.h * scale));
  if (cw > MAX_SIDE || ch > MAX_SIDE || cw * ch > MAX_AREA) return null;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  for (const p of piecesOf(layout, image)) {
    const x0 = Math.round(p.dx * scale);
    const y0 = Math.round(p.dy * scale);
    const x1 = Math.round((p.dx + p.sw) * scale);
    const y1 = Math.round((p.dy + p.sh) * scale);
    if (x1 > x0 && y1 > y0) ctx.drawImage(source, p.sx, p.sy, p.sw, p.sh, x0, y0, x1 - x0, y1 - y0);
  }
  if (image.cap) drawCaption(ctx, image, layout.m, scale);
  return canvas;
}

/** De kleuren van de bronvermelding in de afbeelding (wit papier, dus in beide thema's gelijk). */
const BAND = '#e8f1fb';
const BAND_LINE = '#b9cfe6';
const BAND_TEXT = '#1f2d3d';

/**
 * De bronvermelding: een lichtblauwe band over de volle breedte, van de scheidingslijn tot de
 * onderkant, met de regels erin.
 */
function drawCaption(
  ctx: CanvasRenderingContext2D,
  image: OutputImage,
  margin: number,
  scale: number,
): void {
  const cap = image.cap!;
  const x = Math.max(margin, 12);
  ctx.save();
  ctx.scale(scale, scale);
  const y0 = image.capY + cap.fs * 0.6;
  ctx.fillStyle = BAND;
  ctx.fillRect(0, y0, image.w, image.h - y0 + 1);
  ctx.fillStyle = BAND_LINE;
  ctx.fillRect(0, y0, image.w, Math.max(1, cap.fs / 14));
  ctx.fillStyle = BAND_TEXT;
  ctx.font = cap.font;
  ctx.textBaseline = 'top';
  cap.lines.forEach((line, i) => ctx.fillText(line, x, y0 + cap.fs * 0.6 + i * cap.fs * 1.45));
  ctx.restore();
}

let measureContext: CanvasRenderingContext2D | null = null;

/** Meet tekst met een (onzichtbaar) canvas; zonder canvas (in tests) ruwweg 0,6 × de lettergrootte per teken. */
export function canvasMeasure(): Measure {
  return (text, font) => {
    if (!measureContext && typeof document !== 'undefined') {
      try {
        measureContext = document.createElement('canvas').getContext('2d');
      } catch {
        measureContext = null;
      }
    }
    if (measureContext) {
      measureContext.font = font;
      const width = measureContext.measureText(text).width;
      if (width > 0 || text === '') return width;
    }
    return text.length * (parseFloat(font) || 13) * 0.6;
  };
}

/** Codeert een canvas als PNG, JPEG of WebP; `null` als de browser dat niet kon. */
export function encode(
  canvas: HTMLCanvasElement,
  format: ImageFormat,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    // Voor een PDF: het beeld als PNG (scherp); de PDF eromheen komt daarna.
    const mime = format === 'pdf' ? 'image/png' : FORMATS[format].mime;
    canvas.toBlob((blob) => resolve(blob), mime, quality / 100);
  });
}

/**
 * Leest pixels uit de screenshot via één hergebruikt canvas (zo vaak lezen gaat sneller met
 * `willReadFrequently`). Het hele beeld komt nooit tegelijk op een canvas.
 */
export function canvasReader(
  image: CanvasImageSource,
): (x: number, y: number, w: number, h: number) => Uint8ClampedArray {
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  return (x, y, w, h) => {
    if (!canvas) canvas = document.createElement('canvas');
    if (canvas.width < w || canvas.height < h) {
      canvas.width = Math.max(canvas.width, w);
      canvas.height = Math.max(canvas.height, h);
      ctx = null;
    }
    ctx ??= canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return new Uint8ClampedArray(w * h * 4);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  };
}
