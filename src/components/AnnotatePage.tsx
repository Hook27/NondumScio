import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  displaySize,
  fromDisplay,
  resizeBox,
  toDisplay,
  type Point,
  type Size,
} from '../annotations/geometry';
import {
  BASELINE,
  HIGHLIGHT_OPACITY,
  KEYBOARD_BOX,
  LINE_HEIGHT,
  boxFrom,
  isStroke,
  isStrokeKind,
  keptOnPage,
  moved,
  type Annotation,
  type BoxAnnotation,
  type LineAnnotation,
  type PenAnnotation,
  type TextAnnotation,
  type Tool,
} from '../annotations/model';
import {
  clampPoint,
  penBounds,
  penHandles,
  penPath,
  resizeStroke,
  simplify,
  type PenPoint,
} from '../annotations/pen';
import {
  hasPressure,
  outlinePath,
  penOutline,
  smoothPressure,
  widestWidth,
  withoutFlatPressure,
} from '../annotations/pressure';
import { textWidth, watermarkShape, type WatermarkPlan } from '../annotations/watermark';
import { useI18n } from '../i18n/LanguageContext';
import { format } from '../i18n/format';
import { HANDLES, HANDLE_SIZE, handlePoint, type Edges, type Handle } from '../lib/handles';
import { watchInView } from '../lib/inView';
import { memo } from '../lib/memo';
import type { PageItem } from '../pages/plan';
import { outputScale } from '../pdf/images';
import type { Box } from '../search/pageText';
import type { Candidate } from '../search/run';

/**
 * Wat een pagina nodig heeft van de plek waar de annotaties beheerd worden (AnnotateView). De
 * functies blijven dezelfde en het geheel verandert alleen als een van de waarden verandert (niet
 * bij elke muisbeweging): zo kan een pagina die niets te doen heeft overgeslagen worden.
 * Het concept (wat je nu tekent) gaat daarom apart, alleen naar zijn eigen pagina.
 */
export type AnnotateController = {
  tool: Tool;
  selectedId: number | null;
  editingId: number | null;
  newId: () => number;
  /**
   * Vraagt of deze aanwijzer (vinger, muis of pen) nu iets mag doen: er tekent of sleept er maar één
   * tegelijk, over alle pagina's heen. `false` als er al een ander bezig is. Een stylus gaat voor:
   * de hand die op het scherm rust, kwam vaak eerder neer, en wat die begon vervalt.
   */
  grab: (pointerId: number, pointerType: string) => boolean;
  /** Of deze aanwijzer nog steeds degene is die bezig is. */
  holds: (pointerId: number) => boolean;
  /** Deze aanwijzer is klaar; de volgende mag weer. */
  release: (pointerId: number) => void;
  /** Een nieuwe annotatie met de gekozen kleur, lettergrootte en dikte, op een plek. */
  create: (tool: Exclude<Tool, 'select'>, page: number, from: PenPoint, to?: Point) => Annotation;
  setDraft: (annotation: Annotation | null) => void;
  /** Legt het concept vast (of gooit het weg als het te klein of leeg is). */
  commitDraft: () => void;
  /** Toon redactievakken zoals het resultaat: effen zwart (en niet half doorzichtig). */
  preview?: boolean;
  /** Welke soorten annotatie je kunt aanpakken; de rest staat er alleen (standaard alles). */
  interactive?: (kind: Annotation['kind']) => boolean;
  /** Legt een kant-en-klare annotatie meteen vast. */
  add: (annotation: Annotation) => void;
  select: (id: number | null) => void;
  edit: (id: number | null) => void;
  remove: (id: number) => void;
  nudge: (id: number, dx: number, dy: number) => void;
  /** Zet een treffer van het zoeken aan of uit (een klik op zijn vak). */
  toggleCandidate?: (id: number) => void;
  /** De treffer die even oplicht. */
  focusedCandidate?: number | null;
};

/** Zolang we de grootte van een pagina nog niet kennen, rekenen we met een A4. */
const PLACEHOLDER: Size = { width: 595, height: 842 };

/** De uitleg per pagina nodig om grootte en draaiing te weten; per bestand en pagina bewaard. */
export type PageInfo = { base: Size; rotate: number };
const infoCache = new WeakMap<PDFDocumentProxy, Map<number, PageInfo>>();

export async function pageInfo(pdf: PDFDocumentProxy, pageNumber: number): Promise<PageInfo> {
  const cache = infoCache.get(pdf) ?? new Map<number, PageInfo>();
  infoCache.set(pdf, cache);
  const known = cache.get(pageNumber);
  if (known) return known;
  const page = await pdf.getPage(pageNumber);
  // De basisstand: met de draaiing die de pagina in het bestand zelf al heeft.
  const { width, height } = page.getViewport({ scale: 1, rotation: page.rotate });
  const info = { base: { width, height }, rotate: page.rotate };
  cache.set(pageNumber, info);
  page.cleanup();
  return info;
}

/** De stappen waarin je met de pijltjestoetsen schuift (in punten). */
const NUDGE = 1;
const NUDGE_BIG = 10;

/** Voor pagina's zonder treffers: steeds dezelfde lege lijst, zodat de pagina niet opnieuw tekent. */
const NO_CANDIDATES: Candidate[] = [];

/**
 * Eén pagina op leesbare grootte, met de annotaties erbovenop. Wordt pas getekend als de pagina
 * (bijna) in beeld komt en geeft het geheugen weer vrij als je er ver vandaan scrolt, zodat ook
 * een lang document werkt. De annotaties staan in de basisstand van de pagina; hier worden ze
 * omgerekend naar wat je ziet, met de extra draaiing uit het pagina-plan.
 *
 * Een pagina tekent alleen opnieuw als zijn eigen gegevens veranderen (zie `memo`), dus bij het
 * slepen van een vak tekent alleen de pagina met dat vak mee.
 */
export const AnnotatePage = memo(function AnnotatePage({
  pdf,
  item,
  position,
  fitWidth,
  scale: fixedScale,
  annotations,
  candidates = NO_CANDIDATES,
  draft,
  watermark = null,
  controller,
}: {
  pdf: PDFDocumentProxy;
  item: PageItem;
  /** De plek in het resultaat, vanaf 1. */
  position: number;
  /** De breedte (in beeldpunten) waarop de pagina past (passend, of een kolom van het overzicht). */
  fitWidth: number;
  /** Bij een vaste zoomstap: beeldpunten per punt (de echte maat, zie lib/zoom). Zonder: passend. */
  scale?: number;
  /** De vastgelegde annotaties van deze pagina. */
  annotations: Annotation[];
  /** De treffers van het zoeken op deze pagina (nog geen vakken). */
  candidates?: Candidate[];
  /** Wat er nu getekend, verplaatst of getypt wordt, nog niet vastgelegd: alleen als het hier hoort. */
  draft: Annotation | null;
  /** Het watermerk, als het op deze pagina komt: alleen om te zien, niet aan te klikken. */
  watermark?: WatermarkPlan | null;
  controller: AnnotateController;
}) {
  const { t } = useI18n();
  const [info, setInfo] = useState<PageInfo | null>(null);
  const [active, setActive] = useState(false);
  // Of de pagina met de huidige maat en draaiing echt getekend is (voor `data-rendered`).
  const [rendered, setRendered] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<SVGSVGElement>(null);
  const drag = useRef<{
    mode: 'draw' | 'move' | 'resize';
    start: Point;
    original?: Annotation;
    handle?: string;
    moved: boolean;
  } | null>(null);
  // De aanwijzer die op deze pagina bezig is. Andere vingers tellen niet mee, anders springt een
  // streep heen en weer tussen de vingers en maakt de eerste die optilt de tekening af.
  const pointer = useRef<number | null>(null);
  const busy = (event: PointerEvent) =>
    event.pointerId === pointer.current && controller.holds(event.pointerId);
  const letGo = () => {
    if (pointer.current !== null) controller.release(pointer.current);
    pointer.current = null;
  };
  // Verdwijnt de pagina onder je vinger (weggehaald), dan mag een andere pagina verder.
  const { release } = controller;
  useEffect(
    () => () => {
      if (pointer.current !== null) release(pointer.current);
    },
    [release],
  );
  // De treffer waarop de aanwijzer neerkwam; een klik zonder slepen zet hem aan of uit.
  const candidateClick = useRef<number | null>(null);

  const base = info?.base ?? PLACEHOLDER;
  const extra = item.rotation;
  const shown = displaySize(base, extra);
  // Beeldpunten per punt op de pagina.
  const scale = fixedScale ?? (fitWidth > 0 ? fitWidth / shown.width : 1);
  const width = shown.width * scale;
  const height = shown.height * scale;

  useEffect(() => {
    let cancelled = false;
    void pageInfo(pdf, item.source + 1).then((result) => {
      if (!cancelled) setInfo(result);
    });
    return () => {
      cancelled = true;
    };
  }, [pdf, item.source]);

  // Tekenen als de pagina (bijna) in beeld is; anders het geheugen vrijgeven.
  // Via het scrollvak van het werkvak, zodat de marge ook op een breed scherm meetelt (zie inView).
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    return watchInView(element, setActive);
  }, []);

  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    setRendered(false);
    if (!active || !info || fitWidth <= 0) {
      // Weg met de beeldpunten: een lege pagina houdt zijn plek, maar kost geen geheugen.
      target.width = 0;
      target.height = 0;
      return;
    }
    let task: RenderTask | null = null;
    let cancelled = false;
    void (async () => {
      const page = await pdf.getPage(item.source + 1);
      if (cancelled) return;
      const angle = (((info.rotate + extra) % 360) + 360) % 360;
      const natural = page.getViewport({ scale: 1, rotation: angle });
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const wanted = scale * pixelRatio;
      // Begrensd, zodat een grote pagina op hoge zoom geen onmogelijk grote afbeelding wordt.
      const { scale: renderScale } = outputScale(natural.width, natural.height, wanted * 72);
      const viewport = page.getViewport({ scale: renderScale, rotation: angle });
      // Eerst op een los canvas tekenen, zodat de pagina bij zoomen niet even wit wordt.
      const next = document.createElement('canvas');
      next.width = Math.max(1, Math.round(viewport.width));
      next.height = Math.max(1, Math.round(viewport.height));
      task = page.render({ canvas: next, viewport });
      try {
        await task.promise;
        if (cancelled) return;
        target.width = next.width;
        target.height = next.height;
        target.getContext('2d')?.drawImage(next, 0, 0);
        setRendered(true);
      } catch {
        // Afgebroken (bijvoorbeeld bij zoomen of sluiten): niets aan de hand.
      } finally {
        page.cleanup();
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [active, info, fitWidth, scale, pdf, item.source, extra]);

  /* Omrekenen tussen pagina (punten, basisstand) en scherm (beeldpunten) */

  // Dezelfde functie zolang de maat en draaiing gelijk blijven: dan hoeft een streep zijn vorm niet
  // opnieuw uit te rekenen als er iets anders op de pagina beweegt.
  const toScreen = useCallback(
    (point: Point): Point => {
      const d = toDisplay(base, extra, point);
      return { x: d.x * scale, y: d.y * scale };
    },
    [base, extra, scale],
  );
  /** Een vak uit de basisstand als rechthoek op het scherm (ook bij een gedraaide pagina). */
  const screenRect = (box: Box) => {
    const a = toScreen({ x: box.x, y: box.y });
    const d = toScreen({ x: box.x + box.width, y: box.y + box.height });
    return {
      x: Math.min(a.x, d.x),
      y: Math.min(a.y, d.y),
      width: Math.abs(d.x - a.x),
      height: Math.abs(d.y - a.y),
    };
  };
  const pointerAt = (event: PointerEvent): Point => {
    const box = overlay.current!.getBoundingClientRect();
    return fromDisplay(base, extra, {
      x: (event.clientX - box.left) / scale,
      y: (event.clientY - box.top) / scale,
    });
  };

  /** Een punt van een streep: binnen de pagina, en met een stylus ook hoe hard je drukt. */
  const strokePoint = (event: PointerEvent, stylus: boolean, previous?: number): PenPoint => {
    const point = clampPoint(pointerAt(event), base);
    return stylus ? { ...point, pressure: smoothPressure(event.pressure, previous) } : point;
  };

  /** Wat er op deze pagina staat: de vastgelegde annotaties, met het concept op zijn plek. */
  const shownAnnotations = draft
    ? annotations.some((a) => a.id === draft.id)
      ? annotations.map((a) => (a.id === draft.id ? draft : a))
      : [...annotations, draft]
    : annotations;
  const selected = shownAnnotations.find((a) => a.id === controller.selectedId) ?? null;

  /* Aanwijzen en slepen */

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    // Wordt er getypt, dan sluit een klik elders dat af en doet verder niets.
    if (controller.editingId !== null) {
      if (!(event.target as Element).closest('textarea')) {
        controller.commitDraft();
        event.preventDefault();
      }
      return;
    }
    if (!controller.grab(event.pointerId, event.pointerType)) {
      event.preventDefault();
      return;
    }
    pointer.current = event.pointerId;
    drag.current = null;
    const target = event.target as Element;
    const handle = target.closest<SVGElement>('[data-handle]')?.dataset.handle;
    const annotationId = target.closest<SVGElement | HTMLElement>('[data-annotation]')?.dataset
      .annotation;
    const hit =
      annotationId !== undefined
        ? shownAnnotations.find((a) => a.id === Number(annotationId))
        : undefined;
    const tool = controller.tool;
    const at = pointerAt(event);
    overlay.current!.setPointerCapture?.(event.pointerId);
    candidateClick.current =
      hit || handle
        ? null
        : (candidates.find((candidate) =>
            candidate.boxes.some(
              (box) =>
                at.x >= box.x &&
                at.x <= box.x + box.width &&
                at.y >= box.y &&
                at.y <= box.y + box.height,
            ),
          )?.id ?? null);

    if (handle && selected) {
      drag.current = { mode: 'resize', start: at, original: selected, handle, moved: false };
      event.preventDefault();
    } else if (hit && (tool === 'select' || (tool === 'text' && hit.kind === 'text'))) {
      controller.select(hit.id);
      drag.current = { mode: 'move', start: at, original: hit, moved: false };
      event.preventDefault();
    } else if (tool === 'select') {
      controller.select(null);
    } else if (tool === 'text') {
      const created = controller.create('text', item.key, at);
      controller.setDraft(created);
      controller.select(created.id);
      controller.edit(created.id);
      event.preventDefault();
    } else {
      // Een streep uit de vrije hand begint en blijft op de pagina.
      const from = isStrokeKind(tool)
        ? strokePoint(event, tool === 'pen' && event.pointerType === 'pen')
        : at;
      const created = controller.create(tool, item.key, from, from);
      controller.setDraft(created);
      drag.current = { mode: 'draw', start: from, original: created, moved: false };
      event.preventDefault();
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!busy(event)) return;
    const current = drag.current;
    if (!current?.original) return;
    const at = pointerAt(event);
    const original = current.original;
    if (current.mode === 'move') {
      const dx = at.x - current.start.x;
      const dy = at.y - current.start.y;
      if (!current.moved && Math.hypot(dx, dy) * scale < 3) return;
      current.moved = true;
      controller.setDraft(keptOnPage(moved(original, dx, dy), base));
    } else if (current.mode === 'draw') {
      current.moved = true;
      if (isStroke(original)) {
        // Bij een snelle beweging ook de plekken tussendoor, anders wordt een bocht hoekig.
        const between = event.getCoalescedEvents?.() ?? [];
        let last = original.points[original.points.length - 1];
        const points = (between.length > 0 ? between : [event]).map((e) => {
          last = strokePoint(e, hasPressure(original.points), last?.pressure);
          return last;
        });
        current.original = { ...original, points: [...original.points, ...points] };
        controller.setDraft(current.original);
      } else {
        controller.setDraft(reshaped(original, current.start, at));
      }
    } else if (current.mode === 'resize') {
      current.moved = true;
      controller.setDraft(resized(original, current.handle!, current.start, at, base, extra));
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!busy(event)) return;
    letGo();
    const current = drag.current;
    drag.current = null;
    overlay.current?.releasePointerCapture?.(event.pointerId);
    const clicked = candidateClick.current;
    candidateClick.current = null;
    if (clicked !== null && !current?.moved) controller.toggleCandidate?.(clicked);
    if (!current) return;
    if (!current.moved) {
      controller.setDraft(null);
      return;
    }
    // Een streep uit de vrije hand met alleen de punten die nodig zijn (zonder zichtbaar verschil).
    if (current.mode === 'draw' && current.original && isStroke(current.original)) {
      const points = simplify(withoutFlatPressure(current.original.points));
      controller.setDraft({ ...current.original, points });
    }
    controller.commitDraft();
  };

  /**
   * Een vinger op een greepje of op een vak dat je kunt verslepen: dan niet de pagina laten scrollen
   * (anders breekt de browser het slepen af). `touch-action` helpt hier niet: Chromium kijkt bij
   * aanraken alleen naar het `<svg>` zelf, niet naar wat erin staat; en het hele `<svg>` op `none`
   * zetten zou bij Selecteren het scrollen met een vinger onmogelijk maken. Elders op de pagina
   * scrolt een vinger dus gewoon, ook op een vak dat bij deze taak niet te pakken is (dat heeft geen
   * `data-annotation`, alleen `data-inert`).
   */
  const onTouchStart = (event: TouchEvent) => {
    if ((event.target as Element).closest('[data-handle], [data-annotation]'))
      event.preventDefault();
  };

  /* Toetsenbord */

  const onAnnotationKey = (event: KeyboardEvent, annotation: Annotation) => {
    const step = event.shiftKey ? NUDGE_BIG : NUDGE;
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (event.key in arrows) {
      // De pijl wijst naar wat je op het scherm ziet, ook bij een gedraaide pagina.
      const [dx, dy] = arrows[event.key]!;
      const a = fromDisplay(base, extra, { x: 0, y: 0 });
      const b = fromDisplay(base, extra, { x: dx, y: dy });
      controller.nudge(annotation.id, b.x - a.x, b.y - a.y);
      event.preventDefault();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      controller.remove(annotation.id);
      event.preventDefault();
    } else if (event.key === 'Enter' || event.key === ' ') {
      controller.select(annotation.id);
      if (annotation.kind === 'text' && event.key === 'Enter') {
        controller.setDraft(annotation);
        controller.edit(annotation.id);
      }
      event.preventDefault();
    } else if (event.key === 'Escape') {
      controller.select(null);
    }
  };

  /** Met een gereedschap gekozen plaatst Enter op de pagina zelf een annotatie in het midden. */
  const onPageKey = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget || event.key !== 'Enter') return;
    const tool = controller.tool;
    // Uit de vrije hand tekenen (pen, markeerstift) heeft geen vaste vorm om neer te zetten.
    if (tool === 'select' || isStrokeKind(tool)) return;
    const middle = { x: base.width / 2, y: base.height / 2 };
    if (tool === 'text') {
      const created = controller.create('text', item.key, middle);
      controller.setDraft(created);
      controller.select(created.id);
      controller.edit(created.id);
    } else {
      const half = { x: KEYBOARD_BOX.width / 2, y: KEYBOARD_BOX.height / 2 };
      const from = { x: middle.x - half.x, y: middle.y - half.y };
      const to =
        tool === 'line'
          ? { x: middle.x + half.x, y: middle.y - half.y }
          : { x: middle.x + half.x, y: middle.y + half.y };
      const created = controller.create(tool, item.key, from, to);
      controller.add(created);
      controller.select(created.id);
    }
    event.preventDefault();
  };

  /* Weergave */

  const label = (annotation: Annotation) =>
    annotation.kind === 'text'
      ? format(t.edit.textOf, { text: annotation.text })
      : annotation.kind === 'highlight'
        ? t.edit.highlightOf
        : annotation.kind === 'rect'
          ? t.edit.rectOf
          : annotation.kind === 'redact'
            ? t.redact.boxOf
            : annotation.kind === 'pen'
              ? t.edit.penOf
              : annotation.kind === 'marker'
                ? t.edit.markerOf
                : t.edit.lineOf;

  const common = (annotation: Annotation) => ({
    'data-annotation': annotation.id,
    tabIndex: 0,
    role: 'button',
    'aria-label': label(annotation),
    'aria-pressed': annotation.id === controller.selectedId,
    onKeyDown: (event: KeyboardEvent) => onAnnotationKey(event, annotation),
    onFocus: () => {
      if (controller.editingId === null) controller.select(annotation.id);
    },
  });

  const classes = ['annotate-overlay', `annotate-overlay--${controller.tool}`].join(' ');
  const interactive = (kind: Annotation['kind']) => controller.interactive?.(kind) ?? true;

  return (
    <div
      ref={frame}
      class="annotate-page"
      role="group"
      aria-label={format(t.document.page, { n: position })}
      aria-describedby="annotate-help"
      data-position={position}
      data-rendered={rendered ? 'true' : 'false'}
      tabIndex={0}
      style={{ width: `${width}px`, height: `${height}px` }}
      onKeyDown={onPageKey}
    >
      <canvas
        ref={canvas}
        class="annotate-page__canvas"
        style={{ width: `${width}px`, height: `${height}px` }}
      />
      <svg
        ref={overlay}
        class={classes}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        onTouchStart={onTouchStart}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(event) => {
          if (!busy(event)) return;
          letGo();
          drag.current = null;
          candidateClick.current = null;
          controller.setDraft(null);
        }}
      >
        {candidates.map((candidate) => (
          <g
            key={candidate.id}
            class={[
              'annotate-candidate',
              candidate.checked ? '' : 'annotate-candidate--off',
              candidate.id === controller.focusedCandidate ? 'annotate-candidate--focus' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-candidate={candidate.id}
            aria-hidden="true"
          >
            {candidate.boxes.map((box, i) => {
              const { x, y, width, height } = screenRect(box);
              return <rect key={i} x={x} y={y} width={width} height={height} />;
            })}
          </g>
        ))}
        {shownAnnotations.map((annotation) => {
          if (annotation.id === controller.editingId && annotation.kind === 'text') return null;
          const isSelected =
            annotation.id === controller.selectedId && interactive(annotation.kind);
          // Wat je bij deze taak niet kunt aanpakken, staat er alleen: zonder focus en zonder klik.
          const attributes = interactive(annotation.kind)
            ? common(annotation)
            : { 'data-inert': 'true', 'aria-hidden': 'true' };
          if (annotation.kind === 'text') {
            return (
              <TextShape
                key={annotation.id}
                annotation={annotation}
                at={toScreen({ x: annotation.x, y: annotation.y })}
                scale={scale}
                extra={extra}
                selected={isSelected}
                attributes={attributes}
              />
            );
          }
          if (isStroke(annotation)) {
            return (
              <PenShape
                key={annotation.id}
                annotation={annotation}
                toScreen={toScreen}
                scale={scale}
                selected={isSelected}
                attributes={attributes}
              />
            );
          }
          if (annotation.kind === 'line') {
            return (
              <LineShape
                key={annotation.id}
                annotation={annotation}
                from={toScreen({ x: annotation.x1, y: annotation.y1 })}
                to={toScreen({ x: annotation.x2, y: annotation.y2 })}
                scale={scale}
                selected={isSelected}
                attributes={attributes}
              />
            );
          }
          return (
            <BoxShape
              key={annotation.id}
              annotation={annotation}
              corners={boxCorners(annotation).map(toScreen)}
              scale={scale}
              selected={isSelected}
              preview={Boolean(controller.preview)}
              attributes={attributes}
            />
          );
        })}
        {watermark && <WatermarkMark plan={watermark} shown={shown} scale={scale} />}
        {selected && selected.id !== controller.editingId && selected.kind !== 'text' && (
          <Handles
            annotation={selected}
            toScreen={toScreen}
            scale={scale}
            base={base}
            extra={extra}
          />
        )}
      </svg>
      {draft?.kind === 'text' && draft.id === controller.editingId && (
        <TextEditor
          annotation={draft}
          at={toScreen({ x: draft.x, y: draft.y })}
          scale={scale}
          extra={extra}
          onChange={(text) => controller.setDraft({ ...draft, text })}
          onDone={() => controller.commitDraft()}
        />
      )}
    </div>
  );
});

/** De vier hoeken van een vak in de basisstand: linksboven, rechtsboven, linksonder, rechtsonder. */
function boxCorners(box: BoxAnnotation): Point[] {
  return [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x, y: box.y + box.height },
    { x: box.x + box.width, y: box.y + box.height },
  ];
}

/** Een annotatie die wordt getekend, met het tweede punt op `to`. */
function reshaped(annotation: Annotation, from: Point, to: Point): Annotation {
  if (annotation.kind === 'line') return { ...annotation, x2: to.x, y2: to.y };
  if (
    annotation.kind === 'highlight' ||
    annotation.kind === 'rect' ||
    annotation.kind === 'redact'
  ) {
    return { ...annotation, ...boxFrom(from.x, from.y, to.x, to.y) };
  }
  return annotation;
}

/**
 * Een annotatie waarvan één greepje van `from` naar `to` is gesleept: bij een lijn een uiteinde
 * (p1, p2), bij een vak een hoek of zijde zoals op het scherm (zie `resizeBox`); de rest blijft
 * staan. Bij een streep uit de vrije hand schuiven alle punten naar verhouding mee (zie `resizeStroke`);
 * daar telt hoe ver je sleept, want de greepjes staan op het kader, niet op de streep zelf.
 */
function resized(
  annotation: Annotation,
  handle: string,
  from: Point,
  to: Point,
  base: Size,
  extra: PageItem['rotation'],
): Annotation {
  if (isStroke(annotation)) {
    const a = toDisplay(base, extra, from);
    const b = toDisplay(base, extra, to);
    const delta = { x: b.x - a.x, y: b.y - a.y };
    return {
      ...annotation,
      points: resizeStroke(annotation.points, handle as Handle, delta, base, extra),
    };
  }
  if (annotation.kind === 'line') {
    return handle === 'p1'
      ? { ...annotation, x1: to.x, y1: to.y }
      : { ...annotation, x2: to.x, y2: to.y };
  }
  if (
    annotation.kind === 'highlight' ||
    annotation.kind === 'rect' ||
    annotation.kind === 'redact'
  ) {
    return resizeBox(annotation, handle as Handle, to, base, extra);
  }
  return annotation;
}

type Attributes = Record<string, unknown>;

/**
 * Het watermerk zoals het in het bestand komt: dezelfde maat, plek en hoek (zie `watermarkShape`),
 * en met `textLength` precies even lang als in de PDF. Bovenop de annotaties, zoals bij opslaan,
 * maar zonder aanwijzer: klikken en slepen gaan erdoorheen naar de pagina.
 */
function WatermarkMark({
  plan,
  shown,
  scale,
}: {
  plan: WatermarkPlan;
  shown: Size;
  scale: number;
}) {
  const shape = watermarkShape(plan.text, shown);
  if (!shape) return null;
  const x = shape.x * scale;
  const y = shape.y * scale;
  const size = shape.size * scale;
  return (
    <text
      class="annotate-watermark"
      data-watermark={plan.text}
      aria-hidden="true"
      pointer-events="none"
      x={x}
      y={y}
      transform={`rotate(${shape.angle} ${x} ${y})`}
      fill={plan.color}
      fill-opacity={plan.opacity}
      font-size={size}
      font-weight="bold"
      font-family="Helvetica, Arial, sans-serif"
      textLength={textWidth(plan.text) * size}
      lengthAdjust="spacingAndGlyphs"
      xml:space="preserve"
    >
      {plan.text}
    </text>
  );
}

function TextShape({
  annotation,
  at,
  scale,
  extra,
  selected,
  attributes,
}: {
  annotation: TextAnnotation;
  at: Point;
  scale: number;
  extra: number;
  selected: boolean;
  attributes: Attributes;
}) {
  const size = annotation.size * scale;
  const lines = annotation.text.split('\n');
  const textRef = useRef<SVGTextElement>(null);
  // De ware afmetingen van de tekst, voor het vlak om op te klikken en de rand bij selecteren.
  // Zonder meting (bijvoorbeeld in een test) een schatting.
  const guess = {
    width: Math.max(...lines.map((line) => line.length), 1) * size * 0.55,
    height: lines.length * size * LINE_HEIGHT,
  };
  const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element || typeof element.getBBox !== 'function') return;
    const { width, height } = element.getBBox();
    setMeasured({ width, height: Math.max(height, guess.height) });
  }, [annotation.text, size]);
  const box = measured ?? guess;
  return (
    <g
      {...attributes}
      class={`annotate-shape annotate-shape--text${selected ? ' annotate-shape--selected' : ''}`}
      transform={`translate(${at.x} ${at.y}) rotate(${extra})`}
    >
      <rect
        class="annotate-shape__hit"
        x={-3}
        y={-3}
        width={box.width + 6}
        height={box.height + 6}
      />
      <text
        ref={textRef}
        fill={annotation.color}
        font-size={size}
        font-family="Helvetica, Arial, sans-serif"
      >
        {lines.map((line, i) => (
          <tspan key={i} x={0} y={size * (BASELINE + i * LINE_HEIGHT)} xml:space="preserve">
            {line === '' ? ' ' : line}
          </tspan>
        ))}
      </text>
    </g>
  );
}

function BoxShape({
  annotation,
  corners,
  scale,
  selected,
  preview,
  attributes,
}: {
  annotation: BoxAnnotation;
  corners: Point[];
  scale: number;
  selected: boolean;
  preview: boolean;
  attributes: Attributes;
}) {
  const [a, , , d] = corners as [Point, Point, Point, Point];
  const x = Math.min(a.x, d.x);
  const y = Math.min(a.y, d.y);
  const width = Math.abs(d.x - a.x);
  const height = Math.abs(d.y - a.y);
  const highlight = annotation.kind === 'highlight';
  return (
    <g {...attributes} class={`annotate-shape${selected ? ' annotate-shape--selected' : ''}`}>
      {annotation.kind === 'redact' ? (
        // Tijdens het werken half doorzichtig met een rode stippelrand, zodat je ziet wat eronder
        // staat; in het voorbeeld effen zwart, zoals het resultaat.
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          fill="#000000"
          fill-opacity={preview ? 1 : 0.35}
          stroke={preview ? 'none' : '#d92d20'}
          stroke-width={preview ? undefined : 2}
          stroke-dasharray={preview ? undefined : '6 4'}
          pointer-events="visible"
        />
      ) : (
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          fill={highlight ? annotation.color : 'none'}
          fill-opacity={highlight ? 0.4 : undefined}
          stroke={highlight ? 'none' : annotation.color}
          stroke-width={highlight ? undefined : annotation.strokeWidth * scale}
          pointer-events="visible"
        />
      )}
      {selected && (
        <rect
          class="annotate-shape__outline"
          x={x - 3}
          y={y - 3}
          width={width + 6}
          height={height + 6}
          pointer-events="none"
        />
      )}
    </g>
  );
}

function LineShape({
  annotation,
  from,
  to,
  scale,
  selected,
  attributes,
}: {
  annotation: LineAnnotation;
  from: Point;
  to: Point;
  scale: number;
  selected: boolean;
  attributes: Attributes;
}) {
  return (
    <g
      {...attributes}
      class={`annotate-shape annotate-shape--line${selected ? ' annotate-shape--selected' : ''}`}
    >
      {/* Een bredere, onzichtbare lijn eronder maakt hem makkelijker aan te wijzen. */}
      <line
        x1={from.x}
        y1={from.y}
        x2={to.x}
        y2={to.y}
        stroke="transparent"
        stroke-width={Math.max(annotation.strokeWidth * scale, 14)}
        pointer-events="stroke"
      />
      <line
        x1={from.x}
        y1={from.y}
        x2={to.x}
        y2={to.y}
        stroke={annotation.color}
        stroke-width={annotation.strokeWidth * scale}
        stroke-linecap="round"
        pointer-events="none"
      />
    </g>
  );
}

/**
 * Het stippelkader om een streep op het scherm (in beeldpunten): de omvang van de streep, met de
 * halve dikte en wat ruimte erbij. De greepjes staan op dit kader.
 */
function penFrame(
  annotation: PenAnnotation,
  toScreen: (point: Point) => Point,
  scale: number,
): Edges {
  const bounds = penBounds(annotation.points);
  const corners = [
    toScreen({ x: bounds.x, y: bounds.y }),
    toScreen({ x: bounds.x + bounds.width, y: bounds.y + bounds.height }),
  ];
  const xs = corners.map((corner) => corner.x);
  const ys = corners.map((corner) => corner.y);
  const pad = 3 + (widestWidth(annotation.points, annotation.strokeWidth) * scale) / 2;
  return {
    x0: Math.min(...xs) - pad,
    y0: Math.min(...ys) - pad,
    x1: Math.max(...xs) + pad,
    y1: Math.max(...ys) + pad,
  };
}

/**
 * Een streep uit de vrije hand: dezelfde vloeiende lijn als in de PDF (zie `penCurve`). Een
 * bredere, onzichtbare lijn eronder maakt hem makkelijker aan te wijzen. Geselecteerd staat er een
 * stippelkader omheen, met de greepjes erop (zie `Handles`). De markeerstift is doorzichtig; het is
 * één lijn, dus waar hij over zichzelf heen gaat, wordt hij niet donkerder (ook niet in de PDF). Is
 * hij met een stylus getekend, dan is het een gevulde vorm met wisselende dikte (zie `penOutline`).
 */
function PenShape({
  annotation,
  toScreen,
  scale,
  selected,
  attributes,
}: {
  annotation: PenAnnotation;
  toScreen: (point: Point) => Point;
  scale: number;
  selected: boolean;
  attributes: Attributes;
}) {
  const { points, strokeWidth } = annotation;
  const path = useMemo(() => penPath(points, toScreen), [points, toScreen]);
  // Met druk een gevulde vorm. Onthouden, want bij een pagina vol handschrift is dit veel rekenwerk.
  const filled = useMemo(
    () => (hasPressure(points) ? outlinePath(penOutline(points, strokeWidth), toScreen) : null),
    [points, strokeWidth, toScreen],
  );
  const width = strokeWidth * scale;
  let frame = null;
  if (selected) {
    const { x0, y0, x1, y1 } = penFrame(annotation, toScreen, scale);
    frame = (
      <rect
        class="annotate-shape__outline"
        x={x0}
        y={y0}
        width={x1 - x0}
        height={y1 - y0}
        pointer-events="none"
      />
    );
  }
  return (
    <g
      {...attributes}
      class={`annotate-shape annotate-shape--${annotation.kind}${selected ? ' annotate-shape--selected' : ''}`}
    >
      <path
        d={path}
        fill="none"
        stroke="transparent"
        stroke-width={Math.max(widestWidth(points, strokeWidth) * scale, 14)}
        stroke-linecap="round"
        stroke-linejoin="round"
        pointer-events="stroke"
      />
      {filled !== null ? (
        <path d={filled} fill={annotation.color} pointer-events="none" />
      ) : (
        <path
          d={path}
          fill="none"
          stroke={annotation.color}
          stroke-opacity={annotation.kind === 'marker' ? HIGHLIGHT_OPACITY : undefined}
          stroke-width={width}
          stroke-linecap="round"
          stroke-linejoin="round"
          pointer-events="none"
        />
      )}
      {frame}
    </g>
  );
}

/**
 * De greepjes om een vak, lijn of streep aan te passen: bij een vak dezelfde acht als bij de
 * leesvakken van Platte tekst (hoeken en zijden, genoemd naar hoe je het vak op het scherm ziet),
 * bij een lijn de twee uiteinden, bij een streep uit de vrije hand de acht op zijn kader (zonder de
 * zijgreepjes in een richting waarin hij recht is, zie `penHandles`).
 */
function Handles({
  annotation,
  toScreen,
  scale,
  base,
  extra,
}: {
  annotation: BoxAnnotation | LineAnnotation | PenAnnotation;
  toScreen: (point: Point) => Point;
  scale: number;
  base: Size;
  extra: PageItem['rotation'];
}) {
  let points: [name: string, point: Point, cursor: string][];
  if (isStroke(annotation)) {
    const edges = penFrame(annotation, toScreen, scale);
    points = penHandles(annotation.points, base, extra).map((handle) => [
      handle,
      handlePoint(edges, handle),
      handle,
    ]);
  } else if (annotation.kind === 'line') {
    points = [
      ['p1', toScreen({ x: annotation.x1, y: annotation.y1 }), 'end'],
      ['p2', toScreen({ x: annotation.x2, y: annotation.y2 }), 'end'],
    ];
  } else {
    const corners = boxCorners(annotation).map(toScreen);
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    const edges = {
      x0: Math.min(...xs),
      y0: Math.min(...ys),
      x1: Math.max(...xs),
      y1: Math.max(...ys),
    };
    points = HANDLES.map((handle) => [handle, handlePoint(edges, handle), handle]);
  }
  // De rand (1 beeldpunt) valt half buiten het vlak: samen precies zo groot als in Platte tekst.
  const size = HANDLE_SIZE - 1;
  return (
    <g class="annotate-handles">
      {points.map(([name, point, cursor]) => (
        <rect
          key={name}
          class={`handle handle--${cursor} annotate-handle`}
          data-handle={name}
          x={point.x - size / 2}
          y={point.y - size / 2}
          width={size}
          height={size}
          rx={2}
        />
      ))}
    </g>
  );
}

/** Het tekstveld waarin je typt; sluit af met Escape of door ernaast te klikken. */
function TextEditor({
  annotation,
  at,
  scale,
  extra,
  onChange,
  onDone,
}: {
  annotation: TextAnnotation;
  at: Point;
  scale: number;
  extra: number;
  onChange: (text: string) => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const field = useRef<HTMLTextAreaElement>(null);
  const size = annotation.size * scale;

  // Groei mee met wat er getypt wordt.
  const fit = () => {
    const element = field.current;
    if (!element) return;
    element.style.height = '0';
    element.style.width = '0';
    element.style.height = `${element.scrollHeight}px`;
    element.style.width = `${Math.max(element.scrollWidth + 4, size * 4)}px`;
  };

  // Meteen bij het verschijnen de focus (layout-effect, niet een gewoon effect dat later kan lopen):
  // wie direct na het klikken begint te typen, verliest anders de eerste letter.
  useLayoutEffect(() => {
    field.current?.focus();
    fit();
  }, []);
  useEffect(fit, [annotation.text, size]);

  return (
    <textarea
      ref={field}
      class="annotate-editor"
      aria-label={t.edit.textLabel}
      placeholder={t.edit.textPlaceholder}
      value={annotation.text}
      spellcheck={false}
      rows={1}
      style={{
        left: `${at.x}px`,
        top: `${at.y}px`,
        fontSize: `${size}px`,
        color: annotation.color,
        lineHeight: LINE_HEIGHT,
        transform: `rotate(${extra}deg)`,
      }}
      onInput={(event) => onChange(event.currentTarget.value)}
      onBlur={onDone}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onDone();
        }
        // Binnen het tekstveld horen toetsen bij het typen, niet bij de gereedschappen.
        event.stopPropagation();
      }}
    />
  );
}
