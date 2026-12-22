import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { IconButton } from '../components/Icon';
import { useUndoShortcuts } from '../document/useUndoShortcuts';
import { useI18n } from '../i18n/LanguageContext';
import { useShortcuts } from '../lib/useShortcuts';
import { snapSourceY, sortedCuts } from './analysis';
import {
  boundsOf,
  boxAt,
  cutAt,
  cutOutStrip,
  handleAt,
  moveBox,
  normRect,
  resizeBox,
  type Handle,
} from './edit';
import {
  addDrawnBox,
  commit,
  currentStrip,
  getClipState,
  live,
  redo,
  say,
  setView,
  undo,
  useClipState,
  type ClipImage,
  type ClipState,
  type Tool,
} from './store';
import type { Box, Cut } from './types';

type Point = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };

/** Wat er gesleept wordt. `before` is de stand bij het begin, voor ongedaan maken. */
type Drag =
  | { kind: 'pan'; cx: number; cy: number; sl: number; st: number }
  | { kind: 'draw' | 'cutOut'; p0: Point; p1: Point; before: ClipState }
  | { kind: 'move'; id: number; o: Box; p0: Point; before: ClipState; changed: boolean }
  | {
      kind: 'resize';
      id: number;
      handle: Handle;
      o: Box;
      p0: Point;
      before: ClipState;
      changed: boolean;
    }
  | { kind: 'cut'; id: number; before: ClipState | null; changed: boolean };

const MAX_ZOOM = 8;
const CURSORS: Record<Handle, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
};
const HANDLES: Record<Handle, [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
};
const TOOLS: readonly { id: Tool; key: string; label: 'box' | 'cutOut' | 'cut' | 'hand' }[] = [
  { id: 'box', key: 'K', label: 'box' },
  { id: 'cutOut', key: 'W', label: 'cutOut' },
  { id: 'cut', key: 'S', label: 'cut' },
  { id: 'hand', key: 'H', label: 'hand' },
];

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/**
 * Het beeld: de screenshot met daaroverheen de kaders en knippen (een SVG in bronpixels), het
 * gereedschap, zoomen en de toetsen. Zoals in de losse pagina-knipper.html.
 */
export function ClipViewer({ image, onSave }: { image: ClipImage; onSave: () => void }) {
  const { t } = useI18n();
  const c = t.clip;
  const s = useClipState();
  const viewport = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  /** De vinger, muis of pen die sleept; andere tellen niet mee tot die klaar is. */
  const dragger = useRef<number | null>(null);
  const lastClient = useRef<{ x: number; y: number } | null>(null);
  const moveFrame = useRef(0);
  const scrollFrame = useRef(0);
  const lastAlt = useRef(false);
  const lastNudge = useRef(0);
  /** Na zoomen: welk bronpunt onder welke plek in het venster moet blijven. */
  const anchor = useRef<{ px: number; py: number; cx: number; cy: number } | null>(null);
  const [draft, setDraft] = useState<{ kind: 'draw' | 'cutOut'; r: Rect } | null>(null);
  const [space, setSpace] = useState(false);
  const [cursor, setCursor] = useState('crosshair');
  const [coords, setCoords] = useState<Point | null>(null);
  const { W, H } = image;

  // ---------------------------------------------------------------- zoomen

  const minZoom = () => {
    const vp = viewport.current;
    return vp ? Math.min(0.05, (vp.clientHeight - 24) / H) : 0.05;
  };
  const zoomTo = (z: number, cx?: number, cy?: number) => {
    const vp = viewport.current;
    const st = stage.current;
    if (!vp || !st) return;
    const zoom = getClipState().zoom;
    const next = clamp(z, minZoom(), MAX_ZOOM);
    const x = cx ?? vp.clientWidth / 2;
    const y = cy ?? vp.clientHeight / 2;
    anchor.current = {
      px: (vp.scrollLeft + x - st.offsetLeft) / zoom,
      py: (vp.scrollTop + y - st.offsetTop) / zoom,
      cx: x,
      cy: y,
    };
    setView({ zoom: next });
  };
  const fitWidth = () => {
    const vp = viewport.current;
    if (!vp) return;
    setView({ zoom: clamp((vp.clientWidth - 30) / W, minZoom(), 2) });
  };
  const fitPage = () => {
    const vp = viewport.current;
    if (!vp) return;
    anchor.current = null;
    setView({
      zoom: clamp(Math.min((vp.clientHeight - 30) / H, (vp.clientWidth - 30) / W), minZoom(), 2),
    });
    vp.scrollTop = 0;
  };
  /** Zoom en scroll zo dat de rechthoek (bronpixels) in beeld is. */
  const fitRect = (r: Rect) => {
    const vp = viewport.current;
    if (!vp) return;
    const zoom = clamp(
      Math.min((vp.clientHeight - 40) / r.h, (vp.clientWidth - 40) / r.w),
      minZoom(),
      2,
    );
    pendingScroll.current = r;
    setView({ zoom });
  };
  const zoomBoxes = () => {
    const now = getClipState();
    const b = now.boxes.find((box) => box.id === now.sel) ?? boundsOf(now.boxes);
    if (b) fitRect({ x: b.x - 20, y: b.y - 20, w: b.w + 40, h: b.h + 40 });
  };

  /** Scroll zo dat de rechthoek (bronpixels) midden in beeld staat. */
  const pendingScroll = useRef<Rect | null>(null);
  const scrollTo = (r: Rect) => {
    const vp = viewport.current;
    const st = stage.current;
    if (!vp || !st) return;
    const zoom = getClipState().zoom;
    vp.scrollLeft = st.offsetLeft + (r.x + r.w / 2) * zoom - vp.clientWidth / 2;
    vp.scrollTop =
      st.offsetTop +
      (r.y + Math.min(r.h, (vp.clientHeight - 40) / zoom) / 2) * zoom -
      vp.clientHeight / 2;
  };

  // Na een andere zoom: het punt onder de muis (of het midden) blijft staan.
  useLayoutEffect(() => {
    const vp = viewport.current;
    const st = stage.current;
    if (!vp || !st) return;
    const a = anchor.current;
    if (a) {
      vp.scrollLeft = st.offsetLeft + a.px * s.zoom - a.cx;
      vp.scrollTop = st.offsetTop + a.py * s.zoom - a.cy;
      anchor.current = null;
    }
    if (pendingScroll.current) {
      scrollTo(pendingScroll.current);
      pendingScroll.current = null;
    }
  }, [s.zoom]);

  // Een nieuwe screenshot: passend op de breedte, bovenaan, en de focus op het beeld.
  useLayoutEffect(() => {
    fitWidth();
    if (viewport.current) viewport.current.scrollTop = 0;
    viewport.current?.focus({ preventScroll: true });
  }, [image]);

  // Selectie vanuit de lijsten links: het kader of de knip in beeld brengen.
  useEffect(() => {
    const scroll = (event: Event) => {
      const r = (event as CustomEvent<Rect>).detail;
      scrollTo(r);
    };
    // Het doel onthouden: opruimen kan na het einde van een test vallen, als `document` al weg is.
    const target = document;
    target.addEventListener('clip-scroll-to', scroll);
    return () => target.removeEventListener('clip-scroll-to', scroll);
  }, []);

  // Ctrl + scrollwiel: zoomen rond de muis.
  useEffect(() => {
    const vp = viewport.current;
    if (!vp) return;
    const wheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const r = vp.getBoundingClientRect();
      zoomTo(
        getClipState().zoom * Math.pow(1.0018, -event.deltaY),
        event.clientX - r.left,
        event.clientY - r.top,
      );
    };
    vp.addEventListener('wheel', wheel, { passive: false });
    return () => vp.removeEventListener('wheel', wheel);
  }, []);

  // ---------------------------------------------------------------- aanwijzer

  const pt = (cx: number, cy: number): Point => {
    const r = stage.current!.getBoundingClientRect();
    const zoom = getClipState().zoom;
    return { x: clamp((cx - r.left) / zoom, 0, W), y: clamp((cy - r.top) / zoom, 0, H) };
  };

  const hoverCursor = (p: Point) => {
    const now = getClipState();
    const zoom = now.zoom;
    let next = 'crosshair';
    if (space || now.tool === 'hand') next = drag.current ? 'grabbing' : 'grab';
    else if (now.tool !== 'cutOut' && cutAt(now.boxes, now.cuts, p, 7 / zoom)) next = 'ns-resize';
    else if (now.tool === 'box') {
      const hit = handleAt(now.boxes, now.sel, p, 8 / zoom);
      if (hit) next = CURSORS[hit.handle];
      else if (boxAt(now.boxes, p)) next = 'move';
    } else if (now.tool === 'cut') next = boxAt(now.boxes, p) ? 'row-resize' : 'default';
    setCursor(next);
  };

  /** Een knip op een witregel (met Alt of zonder uitlijnen: precies waar je klikt). */
  const placeCut = (box: Box, y: number, alt: boolean) => {
    const now = getClipState();
    const strip = currentStrip(now);
    return now.options.snap && !alt && strip
      ? snapSourceY(strip, box, y, 30 / now.zoom)
      : { b: box, sy: Math.round(y) };
  };

  const applyDrag = (alt: boolean) => {
    const d = drag.current;
    const client = lastClient.current;
    if (!d || !client) return;
    const vp = viewport.current!;
    if (d.kind === 'pan') {
      vp.scrollLeft = d.sl - (client.x - d.cx);
      vp.scrollTop = d.st - (client.y - d.cy);
      return;
    }
    const p = pt(client.x, client.y);
    if (d.kind === 'draw' || d.kind === 'cutOut') {
      d.p1 = p;
      setDraft({ kind: d.kind, r: normRect(d.p0, d.p1) });
    } else if (d.kind === 'move') {
      const moved = moveBox(
        d.before.boxes,
        d.before.cuts,
        d.id,
        d.o.x + p.x - d.p0.x,
        d.o.y + p.y - d.p0.y,
        { W, H },
      );
      live(moved);
      d.changed = true;
    } else if (d.kind === 'resize') {
      const box = resizeBox(d.o, d.handle, p.x - d.p0.x, p.y - d.p0.y, { W, H });
      live({ boxes: getClipState().boxes.map((b) => (b.id === d.id ? box : b)) });
      d.changed = true;
    } else if (d.kind === 'cut') {
      const now = getClipState();
      const cut = now.cuts.find((x) => x.id === d.id);
      const box = boxAt(now.boxes, p) ?? now.boxes.find((b) => b.id === cut?.b);
      if (!cut || !box) return;
      const spot = placeCut(box, clamp(p.y, box.y, box.y + box.h), alt);
      if (spot.b.id !== cut.b || spot.sy !== cut.sy) {
        const moved: Cut = { ...cut, b: spot.b.id, sy: spot.sy };
        live({ cuts: now.cuts.map((x) => (x.id === d.id ? moved : x)), autoCuts: false });
        d.changed = true;
      }
    }
  };

  /** Meescrollen bij de rand, pas na 12 px slepen en alleen binnen 28 px van de rand. */
  const startAutoScroll = () => {
    cancelAnimationFrame(scrollFrame.current);
    const start = lastClient.current ? { ...lastClient.current } : null;
    let armed = false;
    const step = () => {
      const client = lastClient.current;
      const vp = viewport.current;
      if (!drag.current || drag.current.kind === 'pan' || !client || !vp) return;
      if (!armed && start && Math.hypot(client.x - start.x, client.y - start.y) >= 12) armed = true;
      if (armed) {
        const r = vp.getBoundingClientRect();
        const edge = 28;
        let dy = 0;
        let dx = 0;
        if (client.y < r.top + edge) dy = -(r.top + edge - client.y);
        else if (client.y > r.bottom - edge) dy = client.y - (r.bottom - edge);
        if (client.x < r.left + edge) dx = -(r.left + edge - client.x);
        else if (client.x > r.right - edge) dx = client.x - (r.right - edge);
        if (dx || dy) {
          vp.scrollTop += clamp(dy, -40, 40) * 0.5;
          vp.scrollLeft += clamp(dx, -40, 40) * 0.5;
          applyDrag(false);
        }
      }
      scrollFrame.current = requestAnimationFrame(step);
    };
    scrollFrame.current = requestAnimationFrame(step);
  };

  /** Een andere vinger (of muis, of pen) dan die nu sleept. */
  const isOther = (event: PointerEvent) =>
    drag.current !== null && event.pointerId !== dragger.current;

  const onPointerDown = (event: PointerEvent) => {
    if (isOther(event)) return;
    viewport.current?.focus({ preventScroll: true });
    lastClient.current = { x: event.clientX, y: event.clientY };
    const now = getClipState();
    const p = pt(event.clientX, event.clientY);
    const zoom = now.zoom;
    if (event.button === 1 || space || now.tool === 'hand') {
      event.preventDefault();
      const vp = viewport.current!;
      drag.current = {
        kind: 'pan',
        cx: event.clientX,
        cy: event.clientY,
        sl: vp.scrollLeft,
        st: vp.scrollTop,
      };
    } else if (event.button !== 0) {
      return;
    } else {
      const cut =
        now.tool === 'box' || now.tool === 'cut' ? cutAt(now.boxes, now.cuts, p, 7 / zoom) : null;
      if (cut) {
        setView({ selCut: cut.id });
        drag.current = { kind: 'cut', id: cut.id, before: now, changed: false };
      } else if (now.tool === 'box') {
        const hit = handleAt(now.boxes, now.sel, p, 8 / zoom);
        const inside = hit ? null : boxAt(now.boxes, p);
        if (hit) {
          setView({ sel: hit.b.id, selCut: null });
          drag.current = {
            kind: 'resize',
            id: hit.b.id,
            handle: hit.handle,
            o: hit.b,
            p0: p,
            before: now,
            changed: false,
          };
        } else if (inside) {
          setView({ sel: inside.id, selCut: null });
          drag.current = {
            kind: 'move',
            id: inside.id,
            o: inside,
            p0: p,
            before: now,
            changed: false,
          };
        } else {
          setView({ sel: null, selCut: null });
          drag.current = { kind: 'draw', p0: p, p1: p, before: now };
        }
      } else if (now.tool === 'cutOut') {
        drag.current = { kind: 'cutOut', p0: p, p1: p, before: now };
      } else if (now.tool === 'cut') {
        const box = boxAt(now.boxes, p);
        if (!box) {
          say({ key: 'cutOutside' });
        } else {
          const spot = placeCut(box, p.y, event.altKey);
          const added: Cut = { id: now.nextId, b: spot.b.id, sy: spot.sy };
          commit(
            {
              cuts: [...now.cuts, added],
              selCut: added.id,
              autoCuts: false,
              nextId: now.nextId + 1,
            },
            { before: now, message: { key: 'cutAdded' } },
          );
          drag.current = { kind: 'cut', id: added.id, before: null, changed: false };
        }
      }
    }
    if (drag.current) {
      dragger.current = event.pointerId;
      try {
        stage.current?.setPointerCapture(event.pointerId);
      } catch {
        // Sommige browsers weigeren dit; slepen werkt dan binnen het beeld.
      }
      startAutoScroll();
    }
    hoverCursor(p);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (isOther(event)) return;
    lastClient.current = { x: event.clientX, y: event.clientY };
    const p = pt(event.clientX, event.clientY);
    setCoords({ x: Math.round(p.x), y: Math.round(p.y) });
    if (drag.current) {
      // Hooguit één verwerking per beeldverversing.
      lastAlt.current = event.altKey;
      if (!moveFrame.current) {
        moveFrame.current = requestAnimationFrame(() => {
          moveFrame.current = 0;
          applyDrag(lastAlt.current);
        });
      }
    } else hoverCursor(p);
  };

  const endDrag = (event: PointerEvent) => {
    if (!drag.current || isOther(event)) return;
    if (moveFrame.current) {
      cancelAnimationFrame(moveFrame.current);
      moveFrame.current = 0;
      applyDrag(lastAlt.current);
    }
    const d = drag.current;
    drag.current = null;
    cancelAnimationFrame(scrollFrame.current);
    setDraft(null);
    try {
      stage.current?.releasePointerCapture(event.pointerId);
    } catch {
      // Niet vastgehouden: niets los te laten.
    }
    const now = getClipState();
    if (d.kind === 'draw') {
      const r = normRect(d.p0, d.p1);
      if (r.w * now.zoom >= 6 && r.h * now.zoom >= 6 && r.w >= 4 && r.h >= 4) {
        const box: Box = {
          id: now.nextId,
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.w),
          h: Math.round(r.h),
        };
        // Toevoegen, en (als dat aan staat) meteen bijsnijden.
        addDrawnBox(box, d.before);
      }
    } else if (d.kind === 'cutOut') {
      const r = normRect(d.p0, d.p1);
      if (r.h >= 2) {
        const out = cutOutStrip(now.boxes, r, now.nextId);
        if (out.hit === 0) say({ key: 'stripMissed' });
        else
          commit(
            { boxes: out.boxes, nextId: out.nextId },
            { before: d.before, message: { key: 'stripRemoved', values: { h: Math.round(r.h) } } },
          );
      }
    } else if ((d.kind === 'move' || d.kind === 'resize') && d.changed) {
      commit({}, { before: d.before });
    } else if (d.kind === 'cut' && d.changed) {
      commit({}, d.before ? { before: d.before } : {});
    }
    if (lastClient.current) hoverCursor(pt(lastClient.current.x, lastClient.current.y));
  };

  const onDoubleClick = (event: MouseEvent) => {
    const now = getClipState();
    if (now.tool !== 'box' && now.tool !== 'cut') return;
    const cut = cutAt(now.boxes, now.cuts, pt(event.clientX, event.clientY), 7 / now.zoom);
    if (cut) removeCut(cut.id);
  };

  // ---------------------------------------------------------------- toetsen

  useUndoShortcuts(undo, redo);
  useShortcuts(
    (event) => {
      const target = event.target as HTMLElement | null;
      // Op een knop doen spatie en Enter wat de knop doet.
      if (target?.tagName === 'BUTTON' && (event.key === ' ' || event.key === 'Enter')) return;
      const now = getClipState();
      const key = event.key;
      if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 's') {
        event.preventDefault();
        onSave();
        return;
      }
      if (key === ' ') {
        event.preventDefault();
        setSpace(true);
        setCursor('grab');
        return;
      }
      if (
        (event.ctrlKey || event.metaKey || event.altKey) &&
        !(event.ctrlKey && key.startsWith('Arrow'))
      )
        return;
      const actions: Record<string, () => void> = {
        k: () => setView({ tool: 'box' }),
        w: () => setView({ tool: 'cutOut' }),
        s: () => setView({ tool: 'cut' }),
        h: () => setView({ tool: 'hand' }),
        '+': () => zoomTo(now.zoom * 1.25),
        '=': () => zoomTo(now.zoom * 1.25),
        '-': () => zoomTo(now.zoom / 1.25),
        _: () => zoomTo(now.zoom / 1.25),
        '0': fitWidth,
        p: fitPage,
        z: zoomBoxes,
        Escape: () => setView({ sel: null, selCut: null }),
      };
      const lower = key.length === 1 ? key.toLowerCase() : key;
      const action = actions[lower];
      if (action) {
        event.preventDefault();
        action();
        return;
      }
      if (key === 'Delete' || key === 'Backspace') {
        if (now.selCut !== null) {
          event.preventDefault();
          removeCut(now.selCut);
        } else if (now.sel !== null) {
          event.preventDefault();
          removeBox(now.sel);
        }
        return;
      }
      if (!key.startsWith('Arrow')) return;
      const step = event.shiftKey ? 10 : 1;
      const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
      const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
      // Snel achter elkaar duwen is één stap om ongedaan te maken.
      const at = Date.now();
      const before = at - lastNudge.current > 800 ? now : undefined;
      lastNudge.current = at;
      if (now.selCut !== null) {
        const cut = now.cuts.find((x) => x.id === now.selCut);
        const box = cut && now.boxes.find((b) => b.id === cut.b);
        if (!cut || !box || !dy) return;
        event.preventDefault();
        const moved = { ...cut, sy: clamp(cut.sy + dy, box.y, box.y + box.h) };
        commit(
          { cuts: now.cuts.map((x) => (x.id === cut.id ? moved : x)), autoCuts: false },
          before ? { before } : {},
        );
        return;
      }
      const box = now.boxes.find((b) => b.id === now.sel);
      if (!box) return;
      event.preventDefault();
      if (event.ctrlKey) {
        const grown = {
          ...box,
          w: clamp(box.w + dx, 4, W - box.x),
          h: clamp(box.h + dy, 4, H - box.y),
        };
        commit(
          { boxes: now.boxes.map((b) => (b.id === box.id ? grown : b)) },
          before ? { before } : {},
        );
      } else {
        commit(
          moveBox(now.boxes, now.cuts, box.id, box.x + dx, box.y + dy, { W, H }),
          before ? { before } : {},
        );
      }
    },
    [W, H, onSave, space],
  );

  useEffect(() => {
    const up = (event: KeyboardEvent) => {
      if (event.key === ' ') setSpace(false);
    };
    // Het doel onthouden: opruimen kan na het einde van een test vallen, als `document` al weg is.
    const target = document;
    target.addEventListener('keyup', up);
    return () => target.removeEventListener('keyup', up);
  }, []);

  // ---------------------------------------------------------------- weergave

  const u = 1 / s.zoom;
  const cuts = sortedCuts(s.boxes, s.cuts);
  const zoomPercent =
    s.zoom * 100 >= 10 ? Math.round(s.zoom * 100) : Math.round(s.zoom * 1000) / 10;
  return (
    <div class="clip-viewer">
      <div class="clip-toolbar" role="toolbar" aria-label={c.tools.group}>
        {TOOLS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            class="button button--secondary clip-tool"
            aria-pressed={s.tool === tool.id}
            data-tip={c.tools[`${tool.label}Tip`]}
            onClick={() => setView({ tool: tool.id })}
          >
            {c.tools[tool.label]}
            <kbd aria-hidden="true">{tool.key}</kbd>
          </button>
        ))}
        <span class="clip-toolbar__sep" aria-hidden="true" />
        <div class="zoom-bar" role="group" aria-label={t.pageBar.zoom}>
          <IconButton
            icon="zoomOut"
            label={t.pageBar.zoomOut}
            disabled={s.zoom <= minZoom() + 1e-6}
            onClick={() => zoomTo(s.zoom / 1.25)}
          />
          <output class="zoom-bar__value">{`${zoomPercent}%`}</output>
          <IconButton
            icon="zoomIn"
            label={t.pageBar.zoomIn}
            disabled={s.zoom >= MAX_ZOOM}
            onClick={() => zoomTo(s.zoom * 1.25)}
          />
          <button type="button" class="button button--secondary zoom-bar__fit" onClick={fitWidth}>
            {t.pageBar.fitWidth}
          </button>
          <button type="button" class="button button--secondary zoom-bar__fit" onClick={fitPage}>
            {t.pageBar.fitPage}
          </button>
          <button
            type="button"
            class="button button--secondary zoom-bar__fit"
            disabled={s.boxes.length === 0}
            data-tip={c.zoomBoxesTip}
            onClick={zoomBoxes}
          >
            {c.zoomBoxes}
          </button>
        </div>
        <span class="clip-toolbar__sep" aria-hidden="true" />
        <IconButton icon="undo" label={c.undo} disabled={s.undo.length === 0} onClick={undo} />
        <IconButton icon="redo" label={c.redo} disabled={s.redo.length === 0} onClick={redo} />
      </div>
      <div
        ref={viewport}
        class="clip-viewport"
        role="group"
        tabIndex={0}
        aria-label={c.view}
        data-testid="clip-viewport"
      >
        <div
          ref={stage}
          class="clip-stage"
          style={{ width: `${W * s.zoom}px`, height: `${H * s.zoom}px`, cursor }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={(event) => {
            if (drag.current) endDrag(event);
          }}
          onDblClick={onDoubleClick}
          onPointerLeave={(event) => {
            if (!isOther(event)) setCoords(null);
          }}
        >
          <img class="clip-stage__image" src={image.url} alt="" draggable={false} />
          <svg
            class="clip-stage__overlay"
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {s.boxes.length > 0 && (
              <path
                d={`M0 0H${W}V${H}H0Z${s.boxes.map((b) => `M${b.x} ${b.y}h${b.w}v${b.h}h${-b.w}Z`).join('')}`}
                class="clip-shade"
                fill-rule="evenodd"
              />
            )}
            {s.boxes.map((b, i) => (
              <BoxShape key={b.id} box={b} n={i + 1} selected={b.id === s.sel} u={u} />
            ))}
            {cuts.map((cut, i) => {
              const b = s.boxes.find((box) => box.id === cut.b);
              return b ? (
                <CutShape
                  key={cut.id}
                  cut={cut}
                  box={b}
                  n={i + 1}
                  selected={cut.id === s.selCut}
                  u={u}
                />
              ) : null;
            })}
            {draft && (
              <rect
                class={draft.kind === 'draw' ? 'clip-draft' : 'clip-draft clip-draft--out'}
                x={draft.r.x}
                y={draft.r.y}
                width={draft.r.w}
                height={draft.r.h}
                vector-effect="non-scaling-stroke"
              />
            )}
          </svg>
        </div>
      </div>
      {/* Op het beeld en niet in de knoppenbalk: zo verandert de ruimte niet als ze verschijnen. */}
      {coords && (
        <span class="clip-coords" aria-hidden="true" data-testid="clip-coords">
          {c.coords.replace('{x}', String(coords.x)).replace('{y}', String(coords.y))}
        </span>
      )}
    </div>
  );
}

function BoxShape({
  box: b,
  n,
  selected,
  u,
}: {
  box: Box;
  n: number;
  selected: boolean;
  u: number;
}) {
  const label = String(n);
  const handleSize = 10 * u;
  return (
    <g class={selected ? 'clip-box clip-box--selected' : 'clip-box'} data-box={n}>
      <rect
        class="clip-box__halo"
        x={b.x}
        y={b.y}
        width={b.w}
        height={b.h}
        vector-effect="non-scaling-stroke"
      />
      <rect
        class="clip-box__line"
        x={b.x}
        y={b.y}
        width={b.w}
        height={b.h}
        vector-effect="non-scaling-stroke"
      />
      <rect
        class="clip-box__tag"
        x={b.x}
        y={b.y}
        width={(label.length * 8 + 10) * u}
        height={18 * u}
      />
      <text class="clip-box__label" x={b.x + 5 * u} y={b.y + 13.5 * u} font-size={13 * u}>
        {label}
      </text>
      {selected &&
        (Object.keys(HANDLES) as Handle[]).map((k) => {
          const [fx, fy] = HANDLES[k];
          return (
            <rect
              key={k}
              class="clip-box__handle"
              x={b.x + fx * b.w - handleSize / 2}
              y={b.y + fy * b.h - handleSize / 2}
              width={handleSize}
              height={handleSize}
              vector-effect="non-scaling-stroke"
            />
          );
        })}
    </g>
  );
}

function CutShape({
  cut,
  box: b,
  n,
  selected,
  u,
}: {
  cut: Cut;
  box: Box;
  n: number;
  selected: boolean;
  u: number;
}) {
  const x1 = b.x - 14 * u;
  const x2 = b.x + b.w + 14 * u;
  const tx = b.x + b.w + 16 * u;
  return (
    <g class={selected ? 'clip-cut clip-cut--selected' : 'clip-cut'} data-cut={n}>
      <line
        class="clip-cut__halo"
        x1={x1}
        x2={x2}
        y1={cut.sy}
        y2={cut.sy}
        vector-effect="non-scaling-stroke"
      />
      <line
        class="clip-cut__line"
        x1={x1}
        x2={x2}
        y1={cut.sy}
        y2={cut.sy}
        vector-effect="non-scaling-stroke"
      />
      <rect
        class="clip-cut__tag"
        x={tx}
        y={cut.sy - 10 * u}
        width={(String(n).length * 8 + 26) * u}
        height={20 * u}
        rx={3 * u}
        vector-effect="non-scaling-stroke"
      />
      <text class="clip-cut__label" x={tx + 5 * u} y={cut.sy + 5 * u} font-size={13 * u}>
        {`✂${n}`}
      </text>
    </g>
  );
}

/** Haalt een kader weg (met ongedaan maken). */
export function removeBox(id: number): void {
  const now = getClipState();
  const index = now.boxes.findIndex((b) => b.id === id);
  if (index < 0) return;
  commit(
    { boxes: now.boxes.filter((b) => b.id !== id), sel: null },
    { before: now, message: { key: 'boxRemoved', values: { n: index + 1 } } },
  );
}

/** Haalt een knip weg (met ongedaan maken); daarna plaats je de knippen zelf. */
export function removeCut(id: number): void {
  const now = getClipState();
  commit(
    { cuts: now.cuts.filter((c) => c.id !== id), selCut: null, autoCuts: false },
    { before: now, message: { key: 'cutRemoved' } },
  );
}

/** Brengt een stuk van de screenshot (bronpixels) in beeld. */
export function scrollToSource(r: Rect): void {
  document.dispatchEvent(new CustomEvent('clip-scroll-to', { detail: r }));
}
