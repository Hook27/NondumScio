import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { SaveBusy, SaveStopped, useRedactionProgress } from './SaveBusy';
import { useDocument } from '../document/DocumentContext';
import { useUndoShortcuts } from '../document/useUndoShortcuts';
import { useShortcuts } from '../lib/useShortcuts';
import { useI18n } from '../i18n/LanguageContext';
import { format, plural } from '../i18n/format';
import { useStable } from '../lib/useStable';
import {
  COLORS,
  DEFAULT_COLOR,
  DEFAULT_MARKER_WIDTH,
  DEFAULT_STROKE_WIDTH,
  DEFAULT_TEXT_SIZE,
  LINE_HEIGHT,
  MARKER_WIDTHS,
  STROKE_WIDTHS,
  TEXT_SIZES,
  boxFrom,
  groupByPage,
  isStroke,
  isStrokeKind,
  moved,
  tooSmall,
  unsupportedChars,
  type Annotation,
  type Tool,
} from '../annotations/model';
import {
  PdfSaveError,
  buildPdf,
  downloadPdf,
  editedFileName,
  readSources,
  type SaveErrorCode,
} from '../pdf/save';
import { AnnotatePage, pageInfo, type AnnotateController } from './AnnotatePage';
import { WatermarkPanel } from './WatermarkPanel';
import { displaySize } from '../annotations/geometry';
import { ZOOM_KEYS, nextZoom, realPercent, realWidth } from '../lib/zoom';
import { FileList } from './FilesParts';
import { RadioGroup } from './ConvertParts';
import { Icon, IconButton, type IconName } from './Icon';
import { SaveDialog } from './SaveDialog';
import { PageNav, ZoomBar } from './PageBars';
import { useSaveJob } from './useSaveJob';
import { useUnlock } from './useUnlock';
import { PaneHead, Split, useInfo } from './WorkspaceParts';
import { DPI_CHOICES } from '../pdf/redactOptions';
import type { RedactionReport } from '../pdf/redact';
import { useRedactSearch } from '../search/useRedactSearch';
import { outlinesOf } from '../outline/outline';
import { RedactSearchPanel } from './RedactSearch';
import { OutlinePanel } from './OutlinePanel';

/**
 * De zoomstand: passend (zo breed als het vak), een overzicht met 2, 3 of 4 pagina's naast elkaar
 * (zoals het raster bij de andere taken), of een vaste stap van de echte maat (zie lib/zoom).
 */
export type EditZoom =
  { kind: 'fit' } | { kind: 'overview'; columns: 2 | 3 | 4 } | { kind: 'step'; percent: number };
const FIT: EditZoom = { kind: 'fit' };

/**
 * De volgende zoomstand: kleiner dan passend is het overzicht (2, dan 3, dan 4 naast elkaar),
 * groter de vaste stappen boven passend (`fitPercent`: hoeveel procent passend nu is). `null` als
 * het niet verder kan.
 */
export function stepEditZoom(zoom: EditZoom, dir: 1 | -1, fitPercent: number): EditZoom | null {
  if (zoom.kind === 'overview') {
    if (dir > 0)
      return zoom.columns === 2 ? FIT : { kind: 'overview', columns: zoom.columns === 4 ? 3 : 2 };
    return zoom.columns === 4 ? null : { kind: 'overview', columns: zoom.columns === 2 ? 3 : 4 };
  }
  const from = zoom.kind === 'fit' ? fitPercent : zoom.percent;
  const next = nextZoom(from, dir);
  if (dir > 0) return next === null ? null : { kind: 'step', percent: next };
  if (zoom.kind === 'fit') return { kind: 'overview', columns: 2 };
  // Kleiner vanaf een vaste stap: de stap eronder, zolang die groter is dan passend.
  return next !== null && next > fitPercent + 0.5 ? { kind: 'step', percent: next } : FIT;
}

/** De ruimte tussen pagina's (in beeldpunten), ook in de stijl. */
const PAGE_GAP = 20;
/** Voor pagina's zonder annotaties: steeds dezelfde lege lijst, zodat de pagina niet opnieuw tekent. */
const NO_ANNOTATIONS: Annotation[] = [];

type SaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'stopped' }
  | { status: 'saved'; fileName: string }
  | { status: 'error'; code: SaveErrorCode };

/** Het gereedschap met zijn symbool en de sneltoets. */
const TOOLS = [
  { id: 'select', icon: 'cursor', key: 'v' },
  { id: 'text', icon: 'textTool', key: 't' },
  { id: 'highlight', icon: 'highlighter', key: 'h' },
  { id: 'rect', icon: 'rectangle', key: 'r' },
  { id: 'line', icon: 'lineTool', key: 'l' },
  { id: 'pen', icon: 'penTool', key: 'p' },
  { id: 'marker', icon: 'markerTool', key: 'm' },
] as const;

/** Bij Redigeren: alleen selecteren en redactievakken zetten. */
const REDACT_TOOLS = [
  { id: 'select', icon: 'cursor', key: 'v' },
  { id: 'redact', icon: 'redactTool', key: 'r' },
] as const;

/** De onderdelen van de bediening die uit functies bestaan (zie `useStable`). */
type StableKey =
  | 'interactive'
  | 'newId'
  | 'grab'
  | 'holds'
  | 'release'
  | 'create'
  | 'setDraft'
  | 'commitDraft'
  | 'add'
  | 'select'
  | 'edit'
  | 'remove'
  | 'nudge'
  | 'toggleCandidate';

type DrawingTool = Exclude<Tool, 'select'>;
type ToolEntry = { id: Tool; icon: IconName; key: string };

/**
 * Bewerken: tekst, markeringen en vormen op de pagina's zetten, met een grote paginaweergave
 * en zoomen. De bediening (bestanden, ongedaan maken, downloaden) is zoals bij de andere taken;
 * annotaties horen bij hun pagina en worden bij het downloaden in de pagina zelf getekend.
 *
 * Met `mode="redact"` is het Redigeren: dezelfde weergave, maar met redactievakken als enige
 * gereedschap. Zulke vakken zijn een opdracht: bij het downloaden worden de pagina's waarop ze
 * staan afbeeldingen met het vak zwart erin (zie `pdf/redact.ts`).
 */
export function AnnotateView({ mode = 'annotate' }: { mode?: 'annotate' | 'redact' }) {
  const {
    doc,
    pages,
    activeSources,
    sourceOf,
    annotations,
    redaction,
    setRedaction,
    watermark,
    setWatermark,
    watermarkPlan,
    annotate,
    newAnnotationId,
    undo,
    redo,
    canUndo,
    canRedo,
    add,
    adding,
    beginSave,
    unsaved,
    bookmarks,
    unlockApproved,
  } = useDocument();
  const { t } = useI18n();
  const redactMode = mode === 'redact';
  const rt = t.redact;
  const tools: readonly ToolEntry[] = redactMode ? REDACT_TOOLS : TOOLS;
  const toolName = (id: Tool) =>
    redactMode ? (id === 'select' ? rt.select : rt.redact) : t.edit[id as Exclude<Tool, 'redact'>];
  const info = useInfo(
    <>
      <p>{redactMode ? rt.hint : t.edit.hint}</p>
      {redactMode && <p>{rt.search.hint}</p>}
      {!redactMode && <p>{t.edit.watermark.hint}</p>}
      <p>{redactMode ? rt.shortcuts : t.edit.shortcuts}</p>
    </>,
  );

  const [tool, setTool] = useState<Tool>('select');
  const [colors, setColors] = useState<Record<DrawingTool, string>>({ ...DEFAULT_COLOR });
  const [textSize, setTextSize] = useState<number>(DEFAULT_TEXT_SIZE);
  const [strokeWidth, setStrokeWidth] = useState<number>(DEFAULT_STROKE_WIDTH);
  // De markeerstift heeft zijn eigen (veel bredere) dikte.
  const [markerWidth, setMarkerWidth] = useState<number>(DEFAULT_MARKER_WIDTH);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [zoom, setZoom] = useState<EditZoom>(FIT);
  const [save, setSave] = useState<SaveState>({ status: 'idle' });
  const [asking, setAsking] = useState(false);
  const [preview, setPreview] = useState(false);
  const [report, setReport] = useState<RedactionReport | null>(null);
  // De voortgang van het redigeren en het laden van de tekstherkenning (zie SaveBusy).
  const redactionProgress = useRedactionProgress();
  // Het opslaan: stopt bij Stoppen en als je het scherm verlaat.
  const job = useSaveJob();
  const [askUnlock, unlockDialog] = useUnlock();

  // Het concept (wat je nu tekent, sleept of typt) staat ook in een ref, zodat twee handelingen
  // vlak na elkaar (zoals een klik naast het tekstveld, waarna het veld zijn focus verliest)
  // het niet dubbel vastleggen.
  const [draft, setDraftState] = useState<Annotation | null>(null);
  const draftRef = useRef<Annotation | null>(null);
  const setDraft = (annotation: Annotation | null) => {
    draftRef.current = annotation;
    setDraftState(annotation);
  };

  useUndoShortcuts(undo, redo);

  // Zoeken en markeren (alleen bij Redigeren in beeld): de treffers staan als oranje vakken op de pagina's.
  const search = useRedactSearch({
    pages,
    annotations,
    sourceOf,
    annotate,
    newAnnotationId,
    color: colors.redact,
  });
  // Per pagina één keer gegroepeerd, en alleen opnieuw als de annotaties of treffers veranderen.
  const annotationsByPage = useMemo(() => groupByPage(annotations), [annotations]);
  const candidatesByPage = useMemo(() => groupByPage(search.candidates), [search.candidates]);
  useEffect(() => {
    if (search.focus === null) return;
    const shape = document.querySelector(`[data-candidate="${search.focus}"]`);
    shape?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  }, [search.focus]);

  const selected =
    (draft?.id === selectedId ? draft : annotations.find((a) => a.id === selectedId)) ?? null;
  // Waar de kleur en grootte nu over gaan: de geselecteerde annotatie, of het gekozen gereedschap.
  const subject: DrawingTool | null = selected ? selected.kind : tool === 'select' ? null : tool;

  /* De breedte van het vak, waarop de pagina's passen */

  const container = useRef<HTMLOListElement>(null);
  const [fitWidth, setFitWidth] = useState(0);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setFitWidth(Math.floor(element.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  /* Wat de pagina's mogen doen */

  // De vinger, muis of pen die nu tekent of sleept; andere tellen zolang niet mee.
  const activePointer = useRef<number | null>(null);

  // De functies blijven dezelfde en het geheel verandert niet bij elke muisbeweging (dan verandert
  // alleen het concept): zo hoeven pagina's waar niets aan veranderde niet opnieuw te tekenen.
  const actions = useStable<Required<Pick<AnnotateController, StableKey>>>({
    // Bij Redigeren pak je alleen redactievakken aan; de rest van de annotaties staat er alleen.
    interactive: (kind) => !redactMode || kind === 'redact',
    newId: newAnnotationId,
    grab: (pointerId, pointerType) => {
      if (activePointer.current !== null && activePointer.current !== pointerId) {
        if (pointerType !== 'pen') return false;
        // De stylus neemt het over van je hand: wat die begon, vervalt.
        setDraft(null);
      }
      activePointer.current = pointerId;
      return true;
    },
    holds: (pointerId) => activePointer.current === pointerId,
    release: (pointerId) => {
      if (activePointer.current === pointerId) activePointer.current = null;
    },
    create: (kind, page, from, to = from) => {
      const id = newAnnotationId();
      if (kind === 'text') {
        // De klik komt ongeveer midden op de eerste regel.
        return {
          id,
          page,
          kind,
          x: from.x,
          y: from.y - (textSize * LINE_HEIGHT) / 2,
          text: '',
          size: textSize,
          color: colors.text,
        };
      }
      if (isStrokeKind(kind)) {
        return {
          id,
          page,
          kind,
          points: [from],
          color: colors[kind],
          strokeWidth: kind === 'marker' ? markerWidth : strokeWidth,
        };
      }
      if (kind === 'line') {
        return {
          id,
          page,
          kind,
          x1: from.x,
          y1: from.y,
          x2: to.x,
          y2: to.y,
          color: colors.line,
          strokeWidth,
        };
      }
      return {
        id,
        page,
        kind,
        ...boxFrom(from.x, from.y, to.x, to.y),
        color: colors[kind],
        strokeWidth: kind === 'redact' ? 0 : strokeWidth,
      };
    },
    setDraft,
    commitDraft: () => {
      const current = draftRef.current;
      if (!current) return;
      setDraft(null);
      setEditingId(null);
      if (tooSmall(current)) {
        // Een lege tekst haalt de annotatie weg; een te klein vak is gewoon een klik.
        if (current.kind === 'text') {
          annotate((items) =>
            items.some((a) => a.id === current.id)
              ? items.filter((a) => a.id !== current.id)
              : items,
          );
          setSelectedId(null);
        }
        return;
      }
      annotate((items) =>
        items.some((a) => a.id === current.id)
          ? items.map((a) => (a.id === current.id ? current : a))
          : [...items, current],
      );
      setSelectedId(current.id);
    },
    add: (annotation) => annotate((items) => [...items, annotation]),
    select: setSelectedId,
    edit: setEditingId,
    remove: (id) => {
      annotate((items) => items.filter((a) => a.id !== id));
      setSelectedId(null);
      setEditingId(null);
    },
    nudge: (id, dx, dy) =>
      annotate((items) => items.map((a) => (a.id === id ? moved(a, dx, dy) : a)), `nudge-${id}`),
    toggleCandidate: (id) => search.toggle(id),
  });
  const controller: AnnotateController = useMemo(
    () => ({
      ...actions,
      tool,
      selectedId,
      editingId,
      preview: redactMode && preview,
      focusedCandidate: search.focus,
    }),
    [actions, tool, selectedId, editingId, redactMode, preview, search.focus],
  );

  /* Springen naar een pagina (vanuit de bladwijzers): in beeld, met de focus erop, even oplichtend */

  const [flash, setFlash] = useState<number | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
    },
    [],
  );
  const jumpTo = (position: number) => {
    const item = container.current?.children[position] as HTMLElement | undefined;
    if (!item) return;
    item.scrollIntoView?.({ block: 'start' });
    item.querySelector<HTMLElement>('.annotate-page')?.focus({ preventScroll: true });
    setFlash(pages[position]?.key ?? null);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 1600);
  };

  /* Bladeren: de bladerbalk toont de pagina die bovenaan in beeld staat; de knoppen schuiven erheen */

  const top = useRef<HTMLDivElement>(null);
  const [topPage, setTopPage] = useState(1);
  const shownPage = Math.min(Math.max(1, topPage), Math.max(1, pages.length));
  const goToPage = (n: number) => {
    setTopPage(n);
    const item = container.current?.children[n - 1] as HTMLElement | undefined;
    item?.scrollIntoView?.({ block: 'start' });
  };
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const items = container.current?.children;
      if (!items || items.length === 0) return;
      // De lijn net onder het vaste blok boven de pagina's (op een telefoon: de bovenrand van het
      // scherm). De eerste pagina die daar nog een flink stuk onder uitkomt, is "de pagina van nu".
      const line = Math.max(top.current?.getBoundingClientRect().bottom ?? 0, 0) + 40;
      let found = items.length;
      for (let i = 0; i < items.length; i++) {
        if (items[i]!.getBoundingClientRect().bottom > line) {
          found = i + 1;
          break;
        }
      }
      setTopPage(found);
    };
    // Het doel onthouden: de opruimfunctie kan lopen als de testomgeving al weg is (cleanup.test).
    const doc = document;
    const win = window;
    const onScroll = () => {
      if (!frame) frame = win.requestAnimationFrame(measure);
    };
    // Welk vak ook schuift (het rechtervak, of op een telefoon de hele pagina).
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
    win.addEventListener('resize', onScroll);
    // De hoogte van het vaste blok, zodat springen naar een pagina daar net onder uitkomt (CSS).
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() =>
            container.current?.style.setProperty(
              '--annotate-top',
              `${top.current?.offsetHeight ?? 0}px`,
            ),
          );
    if (top.current) observer?.observe(top.current);
    return () => {
      doc.removeEventListener('scroll', onScroll, { capture: true });
      win.removeEventListener('resize', onScroll);
      observer?.disconnect();
      if (frame) win.cancelAnimationFrame(frame);
    };
  }, []);

  /* Kleur, lettergrootte en dikte: voor het gereedschap, en voor wat geselecteerd is */

  const restyle = (change: Partial<Annotation>, mergeKey: string) => {
    if (!selected) return;
    const updated = { ...selected, ...change } as Annotation;
    if (draft?.id === selected.id) setDraft(updated);
    else annotate((items) => items.map((a) => (a.id === selected.id ? updated : a)), mergeKey);
  };
  const pickColor = (value: string) => {
    if (subject) setColors((current) => ({ ...current, [subject]: value }));
    restyle({ color: value }, `style-color-${selectedId}`);
  };
  const pickTextSize = (value: number) => {
    setTextSize(value);
    if (selected?.kind === 'text') restyle({ size: value }, `style-size-${selectedId}`);
  };
  const pickStroke = (value: number) => {
    if (subject === 'marker') setMarkerWidth(value);
    else setStrokeWidth(value);
    if (selected && selected.kind !== 'text' && selected.kind !== 'highlight') {
      restyle({ strokeWidth: value }, `style-stroke-${selectedId}`);
    }
  };

  const currentColor = selected?.color ?? (subject ? colors[subject] : null);
  const currentTextSize = selected?.kind === 'text' ? selected.size : textSize;
  const currentStroke =
    selected && (selected.kind === 'rect' || selected.kind === 'line' || isStroke(selected))
      ? selected.strokeWidth
      : subject === 'marker'
        ? markerWidth
        : strokeWidth;
  const strokeChoices: readonly number[] = subject === 'marker' ? MARKER_WIDTHS : STROKE_WIDTHS;

  /* Zoomen: hoeveel procent van de echte maat "passend" is, gemeten aan de eerste pagina */

  const [firstPoints, setFirstPoints] = useState(595);
  const firstPage = pages[0];
  const firstPdf = firstPage ? sourceOf(firstPage)?.pdf : undefined;
  useEffect(() => {
    if (!firstPage || !firstPdf) return;
    let cancelled = false;
    void pageInfo(firstPdf, firstPage.source + 1).then((info) => {
      if (!cancelled) setFirstPoints(displaySize(info.base, firstPage.rotation).width);
    });
    return () => {
      cancelled = true;
    };
  }, [firstPdf, firstPage?.source, firstPage?.rotation]);
  const fitPercent = fitWidth > 0 ? realPercent(fitWidth, firstPoints) : 100;

  /* Sneltoetsen: gereedschap kiezen, annotatie verwijderen, zoomen (+ − 0, zoals overal) */

  useShortcuts((event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase();
    const match = tools.find((entry) => entry.key === key);
    const step = ZOOM_KEYS[event.key];
    if (match) {
      setTool(match.id);
      event.preventDefault();
    } else if (event.key === '0' || step !== undefined) {
      const next = step === undefined ? FIT : stepEditZoom(zoom, step, fitPercent);
      if (next) setZoom(next);
      event.preventDefault();
    } else if (event.key === 'Escape') {
      setTool('select');
      setSelectedId(null);
    } else if (
      (event.key === 'Delete' || event.key === 'Backspace') &&
      selectedId !== null &&
      !(event.target instanceof Element && event.target.closest('[data-annotation]'))
    ) {
      controller.remove(selectedId);
      event.preventDefault();
    }
  });

  // Bij een ander gereedschap hoort geen halve bewerking meer.
  const chooseTool = (next: Tool) => {
    if (editingId !== null) controller.commitDraft();
    setTool(next);
    if (next !== 'select') setSelectedId(null);
  };

  /* Opslaan */

  const first = activeSources[0];
  const suggestion = first
    ? editedFileName(first.name, redactMode ? rt.suffix : t.edit.suffix)
    : '';
  const saveAs = async (fileName: string) => {
    setAsking(false);
    setSave({ status: 'saving' });
    setReport(null);
    const progress = redactionProgress.start();
    const saved = beginSave();
    const outcome = await job.run(async (signal) => {
      const files = new Map(
        (doc.status === 'ready' ? doc.sources : []).map((source) => [source.id, source.file]),
      );
      const sources = await readSources(files, pages, { unlock: unlockApproved, signal });
      return buildPdf(sources, pages, {
        annotations,
        watermark: watermarkPlan,
        // Bij meer bestanden komen de pagina's in een nieuw document: de bladwijzers gaan dan mee.
        ...(bookmarks.keep
          ? { outlines: await outlinesOf(activeSources) }
          : { dropBookmarks: true }),
        redaction: { ...redaction, ...progress, onDone: setReport },
        signal,
      });
    });
    // Gestopt (of weggegaan: dan is dit scherm er niet meer en doet dit niets). Niets downloaden.
    if (!outcome.ok && outcome.stopped) {
      setSave({ status: 'stopped' });
      return;
    }
    if (!outcome.ok) {
      const { error } = outcome;
      setSave({ status: 'error', code: error instanceof PdfSaveError ? error.code : 'failed' });
      return;
    }
    downloadPdf(outcome.value, fileName);
    saved();
    setSave({ status: 'saved', fileName });
  };

  // Bij Bewerken tellen de annotaties, bij Redigeren de redactievakken. Dit loopt over alle pagina's
  // en annotaties, dus niet bij elke muisbeweging opnieuw: het concept staat hier buiten.
  const counts = useMemo(() => {
    const onPlan = new Set(pages.map((page) => page.key));
    const used = annotations.filter(
      (a) => (a.kind === 'redact') === redactMode && onPlan.has(a.page),
    );
    const redacted = new Set(
      annotations.filter((a) => a.kind === 'redact' && onPlan.has(a.page)).map((a) => a.page),
    );
    return {
      used: used.length,
      text: used.map((a) => (a.kind === 'text' ? a.text : '')).join(''),
      redactedPages: redacted.size,
    };
  }, [annotations, pages, redactMode]);
  const { redactedPages } = counts;
  const unsupported = redactMode
    ? []
    : unsupportedChars(
        counts.text +
          (draft?.kind === 'text' ? draft.text : '') +
          (watermark.on ? watermark.text : ''),
      );
  const columns = zoom.kind === 'overview' ? zoom.columns : 1;
  // In het overzicht delen de pagina's de breedte, met de ruimte ertussen eraf.
  const pageWidth = columns > 1 ? (fitWidth - (columns - 1) * PAGE_GAP) / columns : fitWidth;
  // Bij een vaste stap: elke pagina op haar echte maat (beeldpunten per punt).
  const fixedScale = zoom.kind === 'step' ? realWidth(1, zoom.percent) : undefined;
  const zoomOut = stepEditZoom(zoom, -1, fitPercent);
  const zoomIn = stepEditZoom(zoom, 1, fitPercent);
  const busy = save.status === 'saving';
  const anyRedaction = redactedPages > 0;

  return (
    <Split
      tools={
        <div class="merge annotate">
          <FileList />
          <OutlinePanel dropped={anyRedaction} onJump={jumpTo} />
          <span id="annotate-help" class="visually-hidden">
            {redactMode ? rt.pageHelp : t.edit.pageHelp}
          </span>
          <div
            class="toolbar toolbar--tools"
            role="toolbar"
            aria-label={redactMode ? rt.toolbar : t.edit.toolbar}
          >
            <div class="toolbar__group" role="group" aria-label={t.edit.tools}>
              {tools.map((entry) => (
                <IconButton
                  key={entry.id}
                  icon={entry.icon}
                  label={toolName(entry.id)}
                  tip={`${toolName(entry.id)} (${entry.key.toUpperCase()})`}
                  aria-pressed={tool === entry.id}
                  aria-keyshortcuts={entry.key.toUpperCase()}
                  onClick={() => chooseTool(entry.id)}
                />
              ))}
            </div>
            <div class="toolbar__group toolbar__group--pinned">
              <IconButton
                icon="undo"
                label={t.pages.undo}
                tip={`${t.pages.undo} (Ctrl + Z)`}
                disabled={!canUndo}
                onClick={undo}
              />
              <IconButton
                icon="redo"
                label={t.pages.redo}
                tip={`${t.pages.redo} (Ctrl + Y)`}
                disabled={!canRedo}
                onClick={redo}
              />
            </div>
            <div class="toolbar__group toolbar__group--wide">
              <input
                id="edit-add"
                class="visually-hidden"
                type="file"
                accept="application/pdf,.pdf"
                multiple
                disabled={adding}
                onChange={(event) => {
                  const files = [...(event.currentTarget.files ?? [])];
                  event.currentTarget.value = '';
                  void add(files);
                }}
              />
              <label for="edit-add" class="button button--secondary">
                <Icon name="filePlus" />
                {adding ? t.merge.adding : t.merge.add}
              </label>
              <button
                type="button"
                class="button"
                disabled={busy || !first}
                onClick={() => askUnlock(pages, () => setAsking(true))}
              >
                <Icon name="download" />
                {busy ? t.pages.saving : t.pages.save}
              </button>
            </div>
          </div>

          {redactMode && <RedactSearchPanel search={search} pages={pages} />}
          {redactMode && (
            <div class="annotate__options">
              <RadioGroup
                legend={rt.resolution}
                name="redact-dpi"
                value={String(redaction.dpi)}
                onChange={(value) => setRedaction({ dpi: Number(value) })}
                options={DPI_CHOICES.map((dpi) => ({
                  value: String(dpi),
                  label: rt[`dpi${dpi}` as 'dpi150' | 'dpi200' | 'dpi300'],
                }))}
              >
                <label class="merge-option">
                  <input
                    type="checkbox"
                    checked={redaction.stripMetadata}
                    onChange={(event) =>
                      setRedaction({ stripMetadata: event.currentTarget.checked })
                    }
                  />
                  {rt.stripMetadata}
                </label>
                <label class="merge-option">
                  <input
                    type="checkbox"
                    checked={redaction.ocr}
                    onChange={(event) => setRedaction({ ocr: event.currentTarget.checked })}
                  />
                  {rt.ocr}
                </label>
                {redaction.ocr && <p class="page-editor__status">{rt.ocrHelp}</p>}
                <label class="merge-option">
                  <input
                    type="checkbox"
                    checked={preview}
                    onChange={(event) => setPreview(event.currentTarget.checked)}
                  />
                  {rt.preview}
                </label>
                {preview && search.candidates.length > 0 && (
                  <p class="page-editor__status">{rt.search.previewWaiting}</p>
                )}
                {selected && (
                  <div class="annotate__row">
                    <button
                      type="button"
                      class="button button--secondary"
                      onClick={() => controller.remove(selected.id)}
                    >
                      <Icon name="trash" />
                      {t.edit.remove}
                    </button>
                  </div>
                )}
              </RadioGroup>
            </div>
          )}
          {!redactMode && (
            <fieldset class="split-method annotate__options">
              <legend class="split-method__legend">{t.edit.options}</legend>
              {!(subject && currentColor) && <p class="annotate__hint">{t.edit.optionsHint}</p>}
              {subject && currentColor && (
                <>
                  <div class="annotate__row" role="group" aria-label={t.edit.color}>
                    {COLORS.map((color) => (
                      <button
                        key={color.id}
                        type="button"
                        class="swatch"
                        style={{ backgroundColor: color.value }}
                        aria-label={t.edit.colors[color.id]}
                        aria-pressed={currentColor.toLowerCase() === color.value}
                        onClick={() => pickColor(color.value)}
                      />
                    ))}
                  </div>
                  {subject === 'text' && (
                    <div class="convert__field">
                      <label for="annotate-size" class="convert__label">
                        {t.edit.textSize}
                      </label>
                      <select
                        id="annotate-size"
                        class="convert__select"
                        value={currentTextSize}
                        onChange={(event) => pickTextSize(Number(event.currentTarget.value))}
                      >
                        {[...new Set<number>([...TEXT_SIZES, currentTextSize])]
                          .sort((a, b) => a - b)
                          .map((size) => (
                            <option key={size} value={size}>
                              {size} pt
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                  {(subject === 'rect' ||
                    subject === 'line' ||
                    (subject !== null && isStrokeKind(subject))) && (
                    <div class="convert__field">
                      <label for="annotate-stroke" class="convert__label">
                        {t.edit.strokeWidth}
                      </label>
                      <select
                        id="annotate-stroke"
                        class="convert__select"
                        value={currentStroke}
                        onChange={(event) => pickStroke(Number(event.currentTarget.value))}
                      >
                        {[...new Set<number>([...strokeChoices, currentStroke])]
                          .sort((a, b) => a - b)
                          .map((width) => (
                            <option key={width} value={width}>
                              {width} pt
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                  {selected && (
                    <div class="annotate__row">
                      <button
                        type="button"
                        class="button button--secondary"
                        onClick={() => controller.remove(selected.id)}
                      >
                        <Icon name="trash" />
                        {t.edit.remove}
                      </button>
                    </div>
                  )}
                </>
              )}
            </fieldset>
          )}
          {!redactMode && (
            <WatermarkPanel
              watermark={watermark}
              pageCount={pages.length}
              onChange={setWatermark}
            />
          )}

          <div class="tools-status">
            <p class="page-editor__status" aria-live="polite">
              {[
                counts.used === 0
                  ? redactMode
                    ? rt.none
                    : t.edit.none
                  : redactMode
                    ? plural(counts.used, rt.countOne, format(rt.count, { n: counts.used }))
                    : plural(
                        counts.used,
                        t.edit.countOne,
                        format(t.edit.count, { n: counts.used }),
                      ),
                // Treffers van het zoeken zijn nog geen vakken: zeg waar het op wacht.
                redactMode &&
                  search.candidates.length > 0 &&
                  plural(
                    search.candidates.length,
                    rt.search.waitingOne,
                    format(rt.search.waitingOther, { n: search.candidates.length }),
                  ),
                unsaved && t.pages.unsaved,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {info.button}
          </div>
          {busy && <SaveBusy text={redactionProgress.text ?? t.pages.saving} onStop={job.stop} />}
          {save.status === 'stopped' && <SaveStopped />}
          {info.panel}
          {redactMode && redactedPages > 0 && (
            <p class="page-editor__status">
              {redaction.ocr
                ? plural(
                    redactedPages,
                    rt.affectedOcrOne,
                    format(rt.affectedOcrOther, { n: redactedPages }),
                  )
                : plural(
                    redactedPages,
                    rt.affectedOne,
                    format(rt.affectedOther, { n: redactedPages }),
                  )}
            </p>
          )}
          {!redactMode && anyRedaction && (
            <p class="page-editor__status">
              {plural(
                redactedPages,
                rt.affectedOne,
                format(rt.affectedOther, { n: redactedPages }),
              )}
            </p>
          )}
          {unsupported.length > 0 && (
            <p class="page-editor__error" role="status">
              {format(t.edit.unsupported, { chars: unsupported.join(' ') })}
            </p>
          )}
          {save.status === 'saved' && (
            <p class="page-editor__saved" role="status">
              {format(t.pages.saved, { name: save.fileName })}
              {report && report.pages.length > 0 && (
                <>
                  {report.pages.length > report.recognized.length && (
                    <>
                      {' '}
                      {plural(
                        report.pages.length - report.recognized.length,
                        rt.verifiedOne,
                        format(rt.verifiedOther, {
                          n: report.pages.length - report.recognized.length,
                        }),
                      )}
                    </>
                  )}
                  {report.recognized.length > 0 && (
                    <>
                      {' '}
                      {plural(
                        report.recognized.length,
                        rt.recognizedOne,
                        format(rt.recognizedOther, { n: report.recognized.length }),
                      )}
                    </>
                  )}
                  {report.extra.length > 0 && (
                    <>
                      {' '}
                      {plural(
                        report.extra.length,
                        rt.extraOne,
                        format(rt.extraOther, { n: report.extra.length }),
                      )}
                    </>
                  )}
                  {report.reduced && ` ${t.convert.reduced}`}
                </>
              )}
            </p>
          )}
          {save.status === 'error' && (
            <p class="page-editor__error" role="alert">
              {t.pages.errors[save.code]}
            </p>
          )}
          {unlockDialog}
          {asking && (
            <SaveDialog
              title={t.saveDialog.saveTitle}
              suggestion={suggestion}
              onConfirm={(fileName) => void saveAs(fileName)}
              onCancel={() => setAsking(false)}
            />
          )}
        </div>
      }
      view={
        <>
          {/* De kop en de blader- en zoombalk blijven samen boven de pagina's staan als je schuift. */}
          <div ref={top} class="annotate__top">
            <PaneHead
              title={t.merge.result}
              meta={plural(pages.length, t.document.pagesOne, t.document.pagesOther)}
            />
            <div class="annotate__bar">
              <PageNav page={shownPage} count={Math.max(1, pages.length)} onPage={goToPage}>
                {format(t.pageBar.page, { n: shownPage, total: pages.length })}
              </PageNav>
              <ZoomBar
                percent={Math.round(
                  zoom.kind === 'step' ? zoom.percent : realPercent(pageWidth, firstPoints),
                )}
                canZoomOut={zoomOut !== null}
                canZoomIn={zoomIn !== null}
                onZoomOut={() => zoomOut && setZoom(zoomOut)}
                onZoomIn={() => zoomIn && setZoom(zoomIn)}
                fits={[
                  {
                    label: t.pageBar.fitWidth,
                    active: zoom.kind === 'fit',
                    onClick: () => setZoom(FIT),
                  },
                ]}
              />
            </div>
          </div>
          <ol ref={container} class="annotate-pages" aria-label={t.edit.pages}>
            {pages.map((page, index) => {
              const source = sourceOf(page);
              if (!source) return null;
              return (
                <li
                  key={page.key}
                  class={`annotate-pages__item${flash === page.key ? ' annotate-pages__item--flash' : ''}`}
                >
                  <p class="annotate-pages__caption">
                    {format(t.document.page, { n: index + 1 })}
                    {activeSources.length > 1 && ` · ${source.name}`}
                  </p>
                  <AnnotatePage
                    pdf={source.pdf}
                    item={page}
                    position={index + 1}
                    fitWidth={pageWidth}
                    scale={fixedScale}
                    annotations={annotationsByPage.get(page.key) ?? NO_ANNOTATIONS}
                    candidates={redactMode ? candidatesByPage.get(page.key) : undefined}
                    draft={draft?.page === page.key ? draft : null}
                    watermark={watermarkPlan?.keys.has(page.key) ? watermarkPlan : null}
                    controller={controller}
                  />
                </li>
              );
            })}
          </ol>
        </>
      }
    />
  );
}
