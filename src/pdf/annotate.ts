import type { PDFDocument, PDFFont, PDFPage } from 'pdf-lib';
import { baseSize, baseToPdf, displaySize, fromDisplay } from '../annotations/geometry';
import {
  BASELINE,
  HIGHLIGHT_OPACITY,
  LINE_HEIGHT,
  drawableText,
  isStroke,
  type Annotation,
  type PenAnnotation,
} from '../annotations/model';
import { penCurve } from '../annotations/pen';
import { hasPressure, penOutline } from '../annotations/pressure';
import { watermarkShape, type WatermarkPlan } from '../annotations/watermark';
import { normalizeRotation, type Rotation } from '../pages/plan';

type PdfLib = typeof import('pdf-lib');

/**
 * De standaardlettertypen (Helvetica, en vet voor het watermerk), per document één keer ingebed
 * en alleen als ze nodig zijn.
 */
export type FontCache = { helvetica?: PDFFont; helveticaBold?: PDFFont };

/** Een kleur als "#rrggbb" in de kleurwaarden (0 tot 1) die pdf-lib verwacht. */
function colorOf(lib: PdfLib, hex: string) {
  const value = /^#([0-9a-f]{6})$/i.exec(hex)?.[1] ?? '000000';
  const channel = (i: number) => parseInt(value.slice(i, i + 2), 16) / 255;
  return lib.rgb(channel(0), channel(2), channel(4));
}

/**
 * Tekent annotaties in de pagina zelf, bovenop de bestaande inhoud. De annotaties staan in
 * de basisstand van de pagina (zie `annotations/model`); een matrix zet dat om naar de
 * PDF-coördinaten van deze pagina, ook als de pagina in het bestand zelf gedraaid is of een
 * uitsnede (CropBox) heeft. Roep dit aan vóórdat de extra draaiing uit het pagina-plan is
 * ingesteld, want die komt er daarna overheen en draait de annotaties dus netjes mee.
 */
export async function drawAnnotations(
  lib: PdfLib,
  doc: PDFDocument,
  page: PDFPage,
  items: readonly Annotation[],
  fonts: FontCache,
): Promise<void> {
  if (items.every((item) => item.kind === 'redact')) return;
  const rotate = normalizeRotation(page.getRotation().angle);
  const box = page.getCropBox();
  const { height } = baseSize(rotate, box);
  const [a, b, c, d, e, f] = baseToPdf(rotate, box);

  // Het lettertype eerst, want inbedden is asynchroon.
  if (items.some((item) => item.kind === 'text')) {
    fonts.helvetica ??= await doc.embedFont(lib.StandardFonts.Helvetica);
  }

  page.pushOperators(lib.pushGraphicsState(), lib.concatTransformationMatrix(a, b, c, d, e, f));
  // Vanaf hier tekenen we in de basisstand met y omhoog; onze plekken hebben y omlaag.
  const up = (y: number) => height - y;

  for (const item of items) {
    // Een redactievak is een opdracht voor het opslaan (de pagina wordt een afbeelding), geen tekening.
    if (item.kind === 'redact') continue;
    const color = colorOf(lib, item.color);
    if (item.kind === 'text') {
      const lines = drawableText(item.text).split('\n');
      lines.forEach((line, i) => {
        if (line === '') return;
        page.drawText(line, {
          x: item.x,
          y: up(item.y + (BASELINE + i * LINE_HEIGHT) * item.size),
          size: item.size,
          font: fonts.helvetica!,
          color,
        });
      });
    } else if (isStroke(item)) {
      drawPen(lib, page, item, up);
    } else if (item.kind === 'line') {
      page.drawLine({
        start: { x: item.x1, y: up(item.y1) },
        end: { x: item.x2, y: up(item.y2) },
        thickness: item.strokeWidth,
        color,
        lineCap: lib.LineCapStyle.Round,
      });
    } else if (item.kind === 'highlight') {
      page.drawRectangle({
        x: item.x,
        y: up(item.y + item.height),
        width: item.width,
        height: item.height,
        color,
        opacity: HIGHLIGHT_OPACITY,
      });
    } else {
      // Een rechthoek: alleen een rand, geen vulling.
      page.drawRectangle({
        x: item.x,
        y: up(item.y + item.height),
        width: item.width,
        height: item.height,
        borderColor: color,
        borderWidth: item.strokeWidth,
      });
    }
  }
  page.pushOperators(lib.popGraphicsState());
}

/**
 * Een streep uit de vrije hand: precies dezelfde bochten als op het scherm (zie `penCurve`), met
 * ronde hoeken en uiteinden. Rechtstreeks als PDF-opdrachten, omdat pdf-lib bij een getekende lijn
 * de hoeken niet rond kan maken. De markeerstift is doorzichtig (/CA, de dekking van lijnen): één
 * lijn wordt in één keer getekend, dus waar hij over zichzelf heen gaat, wordt hij niet donkerder.
 * Een streep van een stylus heeft een wisselende dikte en is daarom een gevulde vorm.
 */
function drawPen(lib: PdfLib, page: PDFPage, item: PenAnnotation, up: (y: number) => number) {
  if (hasPressure(item.points)) {
    // Op honderdsten van een punt: niet te zien, en het bestand blijft klein.
    const x = (value: number) => Math.round(value * 100) / 100;
    const y = (value: number) => x(up(value));
    page.pushOperators(
      lib.pushGraphicsState(),
      lib.setFillingColor(colorOf(lib, item.color)),
      ...penOutline(item.points, item.strokeWidth).flatMap(({ start, parts }) => [
        lib.moveTo(x(start.x), y(start.y)),
        ...parts.map((part) =>
          'c1' in part
            ? lib.appendBezierCurve(
                x(part.c1.x),
                y(part.c1.y),
                x(part.c2.x),
                y(part.c2.y),
                x(part.to.x),
                y(part.to.y),
              )
            : lib.lineTo(x(part.to.x), y(part.to.y)),
        ),
        lib.closePath(),
      ]),
      lib.fill(),
      lib.popGraphicsState(),
    );
    return;
  }
  const { start, segments } = penCurve(item.points);
  const opacity =
    item.kind === 'marker'
      ? [
          lib.setGraphicsState(
            page.node.newExtGState(
              'Marker',
              page.doc.context.obj({ Type: 'ExtGState', CA: HIGHLIGHT_OPACITY }),
            ),
          ),
        ]
      : [];
  page.pushOperators(
    lib.pushGraphicsState(),
    ...opacity,
    lib.setStrokingColor(colorOf(lib, item.color)),
    lib.setLineWidth(item.strokeWidth),
    lib.setLineCap(lib.LineCapStyle.Round),
    lib.setLineJoin(lib.LineJoinStyle.Round),
    lib.moveTo(start.x, up(start.y)),
    ...segments.map(({ c1, c2, to }) =>
      lib.appendBezierCurve(c1.x, up(c1.y), c2.x, up(c2.y), to.x, up(to.y)),
    ),
    lib.stroke(),
    lib.popGraphicsState(),
  );
}

/**
 * Tekent het watermerk op de pagina, bovenop de inhoud en de annotaties. De vorm wordt berekend
 * op de pagina zoals je hem ziet, met de extra draaiing `extra` uit het pagina-plan (zie
 * `watermarkShape`), zodat de tekst ook op een gedraaide pagina van linksonder naar rechtsboven
 * loopt, en daarna omgerekend naar de basisstand. Net als `drawAnnotations` aanroepen vóórdat
 * die extra draaiing is ingesteld.
 */
export async function drawWatermark(
  lib: PdfLib,
  doc: PDFDocument,
  page: PDFPage,
  plan: WatermarkPlan,
  extra: Rotation,
  fonts: FontCache,
): Promise<void> {
  const rotate = normalizeRotation(page.getRotation().angle);
  const box = page.getCropBox();
  const base = baseSize(rotate, box);
  const shape = watermarkShape(plan.text, displaySize(base, extra));
  if (!shape) return;
  const start = fromDisplay(base, extra, shape);
  // Met de klok mee in de basisstand; pdf-lib draait tegen de klok in (y naar boven).
  const angle = shape.angle - extra;
  fonts.helveticaBold ??= await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const [a, b, c, d, e, f] = baseToPdf(rotate, box);
  page.pushOperators(lib.pushGraphicsState(), lib.concatTransformationMatrix(a, b, c, d, e, f));
  page.drawText(plan.text, {
    x: start.x,
    y: base.height - start.y,
    size: shape.size,
    font: fonts.helveticaBold,
    color: colorOf(lib, plan.color),
    opacity: plan.opacity,
    rotate: lib.degrees(-angle),
  });
  page.pushOperators(lib.popGraphicsState());
}
