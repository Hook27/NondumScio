import { useEffect, useRef } from 'preact/hooks';
import { useI18n } from '../i18n/LanguageContext';
import { format } from '../i18n/format';
import { sizeProblem } from './analysis';
import { renderImage } from './render';
import type { ClipImage } from './store';
import type { ClipOptions, Layout } from './types';

/** Hooguit zoveel miniaturen in het linkervak; de rest staat in het grote voorbeeld. */
const THUMBS = 6;

/**
 * De miniaturen van de uitvoer, even na de laatste wijziging opnieuw getekend (zodat slepen en
 * typen vlot blijven). Klikken (of Enter) opent het grote voorbeeld.
 */
export function Thumbs({
  image,
  layout,
  onOpen,
}: {
  image: ClipImage;
  layout: Layout | null;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const p = t.clip.preview;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = box.current;
    if (!element || !layout) return;
    const timer = setTimeout(() => {
      const dpr = window.devicePixelRatio || 1;
      const avail = Math.max(120, element.clientWidth - 14);
      const canvases: HTMLCanvasElement[] = [];
      layout.imgs.slice(0, THUMBS).forEach((im, gi) => {
        const scale = Math.min(1, (avail * dpr) / im.w, (520 * dpr) / im.h);
        const canvas = renderImage(image.el, layout, gi, scale);
        if (!canvas) return;
        canvas.style.width = `${canvas.width / dpr}px`;
        canvas.setAttribute('aria-hidden', 'true');
        canvases.push(canvas);
      });
      element.querySelectorAll('canvas').forEach((old) => {
        old.width = 0;
        old.remove();
      });
      element.prepend(...canvases);
    }, 220);
    return () => clearTimeout(timer);
  }, [image, layout]);
  if (!layout) return <p class="clip-thumbs clip-thumbs--empty">{p.none}</p>;
  const extra = layout.imgs.length - THUMBS;
  return (
    <div
      ref={box}
      class="clip-thumbs"
      role="button"
      tabIndex={0}
      aria-label={p.openArea}
      data-testid="clip-thumbs"
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      {extra > 0 && <span class="clip-thumbs__more">{format(p.more, { n: extra })}</span>}
    </div>
  );
}

/** Aantal kolommen en afbeeldingen, en per afbeelding de maat (met een waarschuwing als te groot). */
export function Summary({ layout, options }: { layout: Layout; options: ClipOptions }) {
  const { t, language } = useI18n();
  const ratio = (w: number, h: number) =>
    (w / h).toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const p = t.clip.preview;
  const n = layout.cols.length;
  const count = layout.imgs.length;
  return (
    <div class="clip-summary" aria-live="polite">
      <p>
        {format(n === 1 ? p.columnsOne : p.columnsOther, { n })}
        {' · '}
        {format(count === 1 ? p.imagesOne : p.imagesOther, { n: count })}
      </p>
      {layout.imgs.map((im, i) => {
        const w = Math.round(im.w * options.scale);
        const h = Math.round(im.h * options.scale);
        const problem = sizeProblem(w, h, options.format);
        return (
          <p key={i} data-testid="clip-size">
            {count > 1 && format(p.numbered, { n: i + 1 })}
            {format(p.size, { w, h, ratio: ratio(w, h) })}
            {problem && (
              <span class="clip-summary__warn">
                {' — '}
                {format(p.tooBig, { why: p.why[problem] })}
              </span>
            )}
          </p>
        );
      })}
    </div>
  );
}

/** Het grote voorbeeld: elke afbeelding zo groot als past, met per afbeelding Opslaan. */
export function PreviewDialog({
  image,
  layout,
  options,
  onSave,
  onClose,
}: {
  image: ClipImage;
  layout: Layout;
  options: ClipOptions;
  onSave: (indices: number[]) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const p = t.clip.preview;
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
    return () => {
      if (element.open && typeof element.close === 'function') element.close();
    };
  }, []);
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const dpr = window.devicePixelRatio || 1;
    const avail = Math.max(200, element.clientWidth - 40);
    const availH = Math.max(200, element.clientHeight - 60);
    const slots = element.querySelectorAll<HTMLElement>('[data-preview-slot]');
    layout.imgs.forEach((im, gi) => {
      const slot = slots[gi];
      if (!slot) return;
      const scale = Math.min(
        1,
        (avail * dpr) / im.w,
        layout.imgs.length === 1 ? (availH * dpr) / im.h : 1,
      );
      const canvas = renderImage(image.el, layout, gi, scale);
      if (!canvas) return;
      canvas.style.width = `${canvas.width / dpr}px`;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', format(p.alt, { n: gi + 1 }));
      slot.replaceChildren(canvas);
    });
  }, [image, layout]);
  const count = layout.imgs.length;
  return (
    <dialog
      ref={dialog}
      class="clip-preview"
      aria-labelledby="clip-preview-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div class="clip-preview__head">
        <h2 id="clip-preview-title">{p.title}</h2>
        <button type="button" class="button" onClick={() => onSave(layout.imgs.map((_, i) => i))}>
          {count > 1 ? p.saveAll : p.save}
        </button>
        <button type="button" class="button button--secondary" onClick={onClose}>
          {p.close}
        </button>
      </div>
      <div ref={body} class="clip-preview__body">
        {layout.imgs.map((im, gi) => {
          const w = Math.round(im.w * options.scale);
          const h = Math.round(im.h * options.scale);
          const problem = sizeProblem(w, h, options.format);
          return (
            <figure key={gi} class="clip-preview__item">
              <div data-preview-slot />
              <figcaption class="clip-preview__caption">
                <span>
                  {count > 1 && `${format(p.image, { n: gi + 1, total: count })} · `}
                  {`${w} × ${h} px`}
                  {problem && (
                    <span class="clip-summary__warn">
                      {' — '}
                      {format(p.tooBig, { why: p.why[problem] })}
                    </span>
                  )}
                </span>
                {count > 1 && (
                  <button
                    type="button"
                    class="button button--secondary"
                    disabled={problem !== null}
                    onClick={() => onSave([gi])}
                  >
                    {format(p.saveImage, { n: gi + 1 })}
                  </button>
                )}
              </figcaption>
            </figure>
          );
        })}
      </div>
    </dialog>
  );
}
