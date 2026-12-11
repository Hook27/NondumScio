import type { ComponentChildren } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Dropzone } from '../components/Dropzone';
import { IconButton } from '../components/Icon';
import { useSaveDialog } from '../components/SaveDialog';
import { useI18n } from '../i18n/LanguageContext';
import { format } from '../i18n/format';
import { withoutExtension } from '../lib/fileName';
import { formatFileSize } from '../lib/format';
import { typingIn } from '../lib/useShortcuts';
import { downloadFile } from '../pdf/save';
import { sizeProblem, sortedCuts } from './analysis';
import { PreviewDialog, Summary, Thumbs } from './ClipPreview';
import { ClipViewer, removeBox, removeCut, scrollToSource } from './ClipViewer';
import { swapBox } from './edit';
import { FORMATS, suggestName } from './names';
import { captionBlock, captionParts, type CaptionBlock } from './caption';
import { ocrDpi, pagesToPdf, pdfTextSize, pdfTitle, type PdfPage } from './pdf';
import { canvasMeasure, encode, renderImage } from './render';
import {
  answerMismatch,
  applyPdfAdvice,
  DEFAULT_OPTIONS,
  closeImage,
  commit,
  currentLayout,
  currentProject,
  getClipState,
  loadRememberedOptions,
  markSaved,
  moreOpen,
  openFiles,
  openImage,
  openProjectFile,
  RATIOS,
  rememberMoreOpen,
  SCALES,
  say,
  setOption,
  setSource,
  setView,
  trimBoxes,
  useClipState,
  type ClipImage,
  type Message,
} from './store';
import type { ClipOptions, ImageFormat, Layout } from './types';

/**
 * Webpagina knippen: een artikel uit een lange screenshot van een hele webpagina (bijvoorbeeld van
 * GoFullPage) knippen en als kolommen naast elkaar in één liggende afbeelding zetten. Overgenomen
 * uit de losse pagina-knipper.html: kaders om het artikel, stroken weglaten, knippen op witregels,
 * voorbeeld en opslaan. Links de keuzes, rechts de screenshot met het gereedschap.
 */
export function ClipTool() {
  const { t } = useI18n();
  // De keuzes van de vorige keer (één keer, vóór de eerste weergave).
  loadRememberedOptions();
  const s = useClipState();
  const [ask, saveDialog] = useSaveDialog();
  const [preview, setPreview] = useState(false);
  // Tijdens het opslaan (afbeeldingen of een PDF): om te kunnen stoppen.
  const [stopper, setStopper] = useState<AbortController | null>(null);
  const caption = useCaption();
  const layout = s.image ? currentLayout(s, caption) : null;

  // Plakken (Ctrl+V) van een screenshot uit het klembord, behalve in een tekstveld.
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (typingIn(document.activeElement)) return;
      const item = [...(event.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (file) {
        event.preventDefault();
        void openImage(file);
      }
    };
    // Het doel onthouden: opruimen kan na het einde van een test vallen, als `document` al weg is.
    const target = document;
    target.addEventListener('paste', paste);
    return () => target.removeEventListener('paste', paste);
  }, []);

  /** Eerst het naamvenster, dan de afbeeldingen (met een volgnummer als het er meer zijn). */
  const save = (indices?: number[]) => {
    // Niet twee keer tegelijk: de knop Opslaan is dan grijs, en dit geldt ook voor Ctrl+S en het
    // grote voorbeeld.
    if (stopper) return;
    const now = getClipState();
    const current = now.image ? currentLayout(now, caption) : null;
    if (!now.image || !current) return;
    const which = indices ?? current.imgs.map((_, i) => i);
    const total = current.imgs.length;
    const { extension } = FORMATS[now.options.format];
    const base = suggestName(now.image.name, t.clip.save.fallback);
    const single = which.length === 1 && total > 1;
    const pdf = now.options.format === 'pdf';
    ask({
      title: pdf
        ? t.clip.save.titlePdf
        : which.length > 1
          ? format(t.clip.save.titleMany, { n: which.length })
          : t.clip.save.title,
      suggestion:
        (single ? format(t.clip.save.part, { name: base, n: which[0]! + 1, total }) : base) +
        extension,
      extension,
      onConfirm: (fileName) => {
        // PDF: één bestand met een pagina per afbeelding.
        if (now.options.format === 'pdf') {
          const title = pdfTitle(now.source.url, now.image!.name);
          const controller = new AbortController();
          // Het grote voorbeeld dicht, zodat Stoppen bereikbaar is.
          setPreview(false);
          setStopper(controller);
          void savePdf(
            now.image!,
            current,
            now.options,
            which,
            fileName,
            title,
            controller.signal,
          ).finally(() => setStopper(null));
          return;
        }
        const name = withoutExtension(fileName, extension);
        const controller = new AbortController();
        // Bij meer dan één afbeelding het grote voorbeeld dicht, zodat Stoppen bereikbaar is; wie
        // daar één afbeelding opslaat, kan er daarna nog een kiezen.
        if (which.length > 1) setPreview(false);
        setStopper(controller);
        void saveImages(
          now.image!,
          current,
          now.options,
          which,
          (gi) =>
            total > 1 && !single
              ? `${format(t.clip.save.part, { name, n: gi + 1, total })}${extension}`
              : `${name}${extension}`,
          controller.signal,
        ).finally(() => setStopper(null));
      },
    });
  };

  /** Project opslaan: kaders, knippen en keuzes als .knipper.json, na het naamvenster. */
  const saveProject = () => {
    const now = getClipState();
    const project = currentProject();
    if (!now.image || !project) return;
    const extension = '.knipper.json';
    ask({
      title: t.clip.project.saveTitle,
      suggestion: suggestName(now.image.name, t.clip.project.fallback) + extension,
      extension,
      onConfirm: (fileName) => {
        const blob = new Blob([JSON.stringify(project, null, 1)], { type: 'application/json' });
        downloadFile(blob, fileName, 'application/json');
        say({ key: 'projectSaved', values: { name: fileName } });
      },
    });
  };

  return (
    <section class="workspace clip" aria-label={t.clip.toolbar}>
      <div class="workspace__tools">
        {s.image && <FileBar image={s.image} onSaveProject={() => saveProject()} />}
        {s.image && <BoxesPanel />}
        <LayoutPanel layout={layout} />
        <OutputPanel />
        {s.image && (
          <section class="compare-settings clip-section" aria-labelledby="clip-preview-heading">
            <h3 id="clip-preview-heading" class="clip-section__title">
              {t.clip.preview.title}
            </h3>
            <Thumbs image={s.image} layout={layout} onOpen={() => setPreview(true)} />
            {layout && (
              <Summary
                layout={layout}
                options={s.options}
                pdf={
                  s.options.format === 'pdf'
                    ? pdfTextSize(layout, s.boxes, s.options, caption)
                    : null
                }
                onAdvice={applyPdfAdvice}
              />
            )}
          </section>
        )}
        {/* De knoppen en de melding staan vast onderaan het linkervak (zie styles.css). */}
        <div class="clip-footer">
          {s.image && (
            <div class="clip-row clip-row--buttons">
              <button
                type="button"
                class="button button--secondary"
                disabled={!layout}
                onClick={() => setPreview(true)}
              >
                {t.clip.preview.open}
              </button>
              <button
                type="button"
                class="button clip-save"
                disabled={!layout || stopper !== null}
                aria-keyshortcuts="Control+S"
                onClick={() => save()}
              >
                {t.clip.preview.save}
                <kbd aria-hidden="true">{t.clip.preview.saveKey}</kbd>
              </button>
              {stopper && (
                <button
                  type="button"
                  class="button button--secondary"
                  onClick={() => stopper.abort()}
                >
                  {t.clip.preview.stop}
                </button>
              )}
            </div>
          )}
          <Status message={s.message} />
        </div>
      </div>
      <div
        class="workspace__view clip-view"
        onDragOver={(event) => {
          if (s.image) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!s.image) return;
          event.preventDefault();
          // Een screenshot, een project, of beide tegelijk.
          void openFiles([...(event.dataTransfer?.files ?? [])]);
        }}
      >
        {s.image ? <ClipViewer image={s.image} onSave={() => save()} /> : <Empty />}
      </div>
      {s.mismatch && <MismatchDialog />}
      {preview && s.image && layout && (
        <PreviewDialog
          image={s.image}
          layout={layout}
          options={s.options}
          onSave={(indices) => save(indices)}
          onClose={() => setPreview(false)}
        />
      )}
      {saveDialog}
    </section>
  );
}

/**
 * Maakt de afbeeldingen een voor een en biedt ze aan als download. Na Stoppen komt er geen download
 * meer bij, ook niet van de afbeelding die op dat moment gemaakt wordt; wat al gedownload is, blijft.
 */
async function saveImages(
  image: ClipImage,
  layout: Layout,
  options: ClipOptions,
  which: number[],
  nameOf: (index: number) => string,
  signal: AbortSignal,
): Promise<void> {
  say({ key: 'saving' });
  let done = 0;
  try {
    // Even de melding laten tekenen voordat het zware werk begint.
    await unlessAborted(new Promise((resolve) => setTimeout(resolve, 30)), signal);
    for (const gi of which) {
      signal.throwIfAborted();
      const im = layout.imgs[gi]!;
      const problem = sizeProblem(
        Math.round(im.w * options.scale),
        Math.round(im.h * options.scale),
        options.format,
      );
      if (problem) {
        say({ key: 'tooBig', values: { n: gi + 1, why: problem }, warn: true });
        return;
      }
      const canvas = renderImage(image.el, layout, gi, options.scale);
      if (!canvas) {
        say({ key: 'renderFailed', warn: true });
        return;
      }
      const encoding = encode(canvas, options.format, options.quality);
      // Ook na Stoppen het canvas vrijgeven, zodra het klaar is.
      const free = () => {
        canvas.width = 0;
        canvas.height = 0;
      };
      void encoding.then(free, free);
      const blob = await unlessAborted(encoding, signal);
      if (!blob) {
        say({ key: 'encodeFailed', warn: true });
        return;
      }
      const last = nameOf(gi);
      downloadFile(blob, last, FORMATS[options.format].mime);
      done++;
      say({ key: 'saved', values: { name: last, size: blob.size } });
      // Meerdere downloads vlak na elkaar: even tijd ertussen, anders slaat de browser er een over.
      if (which.length > 1)
        await unlessAborted(new Promise((resolve) => setTimeout(resolve, 400)), signal);
    }
  } catch (error) {
    if (!signal.aborted) throw error;
    const total = which.length;
    say(
      done === 0
        ? { key: 'stopped' }
        : { key: done === 1 ? 'stoppedPartOne' : 'stoppedPart', values: { n: done, total } },
    );
    return;
  }
  if (which.length > 1) say({ key: 'savedMany', values: { n: which.length } });
  if (which.length === layout.imgs.length) markSaved();
}

/** Maakt de afbeeldingen en zet ze als A4-pagina's in één PDF, die als download wordt aangeboden. */
async function savePdf(
  image: ClipImage,
  layout: Layout,
  options: ClipOptions,
  which: number[],
  fileName: string,
  title: string,
  signal: AbortSignal,
): Promise<void> {
  say({ key: 'saving' });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const pages: PdfPage[] = [];
  let engine: Awaited<ReturnType<(typeof import('../pdf/ocr'))['openOcr']>> | null = null;
  try {
    for (const [i, gi] of which.entries()) {
      signal.throwIfAborted();
      const im = layout.imgs[gi]!;
      const problem = sizeProblem(
        Math.round(im.w * options.scale),
        Math.round(im.h * options.scale),
        options.format,
      );
      if (problem) {
        say({ key: 'tooBig', values: { n: gi + 1, why: problem }, warn: true });
        return;
      }
      const shot = await pngOf(image, layout, gi, options.scale);
      if (!shot) return;
      const page: PdfPage = { png: shot.png, width: shot.width, height: shot.height };
      if (options.ocr) {
        if (!engine) {
          const { openOcr } = await import('../pdf/ocr');
          const opening = openOcr((progress) => {
            // Na Stoppen niets meer melden: anders overschrijft het laden "Gestopt".
            if (!signal.aborted)
              say({ key: 'ocrLoading', values: { p: Math.round(progress * 100) } });
          });
          engine = await unlessAborted(opening, signal).catch((error: unknown) => {
            // Gestopt tijdens het laden: de herkenner alsnog sluiten zodra hij er is.
            void opening.then(
              (late) => late.close(),
              () => {},
            );
            throw error;
          });
        }
        say({ key: 'recognizing', values: { n: i + 1, total: which.length } });
        // Herkennen op 100 % (beter dan op een kleinere schaal); past dat niet, dan op het beeld zelf.
        const full = options.scale === 1 ? shot : await pngOf(image, layout, gi, 1, true);
        const source = full ?? shot;
        page.words = await unlessAborted(
          engine.recognize(source.png, ocrDpi(shot.width, shot.height, source.width)),
          signal,
        );
        page.ocrWidth = source.width;
      }
      pages.push(page);
    }
    signal.throwIfAborted();
  } catch {
    say(signal.aborted ? { key: 'stopped' } : { key: 'ocrFailed', warn: true });
    return;
  } finally {
    engine?.close();
  }
  let bytes: Uint8Array;
  try {
    bytes = await pagesToPdf(pages, title);
  } catch {
    say({ key: 'renderFailed', warn: true });
    return;
  }
  if (signal.aborted) {
    say({ key: 'stopped' });
    return;
  }
  downloadFile(bytes, fileName, 'application/pdf');
  say({ key: 'savedPdf', values: { name: fileName, size: bytes.length, n: pages.length } });
  if (which.length === layout.imgs.length) markSaved();
}

/**
 * Afbeelding `index` als PNG op schaal `scale`, met de maat in beeldpunten. Lukt het niet, dan een
 * melding en null (met `quiet` geen melding: dan is het een extra die ook mag ontbreken).
 */
async function pngOf(
  image: ClipImage,
  layout: Layout,
  index: number,
  scale: number,
  quiet = false,
): Promise<{ png: Uint8Array; width: number; height: number } | null> {
  const canvas = renderImage(image.el, layout, index, scale);
  if (!canvas) {
    if (!quiet) say({ key: 'renderFailed', warn: true });
    return null;
  }
  const { width, height } = canvas;
  const blob = await encode(canvas, 'pdf', 100);
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) {
    if (!quiet) say({ key: 'encodeFailed', warn: true });
    return null;
  }
  return { png: new Uint8Array(await blob.arrayBuffer()), width, height };
}

/** Wacht op `promise`, maar geeft meteen op als er gestopt wordt. */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** De melding onderaan: wat er net gebeurd is, of wat er misging. */
function Status({ message }: { message: Message }) {
  const { t, language } = useI18n();
  const values = { ...message.values };
  if (typeof values.size === 'number') values.size = formatFileSize(values.size, language);
  if (message.key === 'tooBig' && typeof values.why === 'string')
    values.why = t.clip.preview.why[values.why as 'side' | 'area' | 'webp'];
  return (
    <p
      class={message.warn ? 'clip-status clip-status--warn' : 'clip-status'}
      role="status"
      data-testid="clip-status"
    >
      {format(t.clip.msg[message.key], values)}
    </p>
  );
}

/** Zonder screenshot: het sleepvak en de vier stappen. */
function Empty() {
  const { t } = useI18n();
  const c = t.clip;
  return (
    <Dropzone
      title={c.dropTitle}
      dropTitle={c.dropActive}
      hint={c.dropHint}
      inputId="clip-file"
      accept="image/*,.json,application/json"
      chooseLabel={c.choose}
      onFiles={(files) => void openFiles(files)}
    >
      <div class="clip-steps">
        <h3 class="clip-steps__title">{c.stepsTitle}</h3>
        <ol>
          <li>{c.step1}</li>
          <li>{c.step2}</li>
          <li>{c.step3}</li>
          <li>{c.step4}</li>
        </ol>
      </div>
    </Dropzone>
  );
}

/** Naam en maat van de screenshot, een andere openen, en sluiten (met een vraag als er werk is). */
function FileBar({ image, onSaveProject }: { image: ClipImage; onSaveProject: () => void }) {
  const { t, language } = useI18n();
  const c = t.clip;
  const { boxes, storageFull } = useClipState();
  const [asking, setAsking] = useState(false);
  const inputId = useId();
  const projectId = useId();
  return (
    <div class="document-bar clip-file">
      <div class="clip-file__text">
        <p class="clip-file__name" data-tip={image.name}>
          {image.name}
        </p>
        <p class="clip-file__meta">
          {format(c.fileInfo, {
            w: image.W,
            h: image.H,
            size: formatFileSize(image.size, language),
          })}
          {image.sha && (
            <>
              {' · '}
              <span
                data-tip={format(c.project.shaFull, { value: image.sha })}
                data-testid="clip-sha"
              >
                {format(c.project.sha, { value: image.sha.slice(0, 16) })}
              </span>
            </>
          )}
        </p>
      </div>
      <input
        id={inputId}
        class="visually-hidden"
        type="file"
        accept="image/*"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void openImage(file);
          event.currentTarget.value = '';
        }}
      />
      <label for={inputId} class="button button--secondary">
        {c.open}
      </label>
      <IconButton
        icon="close"
        label={c.close}
        onClick={() => (boxes.length > 0 ? setAsking(true) : closeImage())}
      />
      <div class="clip-file__project">
        <button
          type="button"
          class="button button--secondary"
          data-tip={c.project.saveTip}
          onClick={onSaveProject}
        >
          {c.project.save}
        </button>
        <input
          id={projectId}
          class="visually-hidden"
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) void openProjectFile(file);
            event.currentTarget.value = '';
          }}
        />
        <label for={projectId} class="button button--secondary" data-tip={c.project.loadTip}>
          {c.project.load}
        </label>
      </div>
      {storageFull && (
        <p class="compare__warning clip-file__warning" role="alert">
          {c.project.storageFull}
        </p>
      )}
      {asking && (
        <ConfirmDialog
          title={c.closeAsk.title}
          text={c.closeAsk.text}
          cancel={c.closeAsk.cancel}
          confirm={c.closeAsk.confirm}
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            closeImage();
          }}
        />
      )}
    </div>
  );
}

/** De kaders in plakvolgorde: kiezen, omhoog, omlaag, weghalen. */
function BoxesPanel() {
  const { t } = useI18n();
  const b = t.clip.boxes;
  const s = useClipState();
  return (
    <section class="compare-settings clip-section" aria-labelledby="clip-boxes-heading">
      <h3 id="clip-boxes-heading" class="clip-section__title">
        {b.title} <span class="clip-count">{s.boxes.length}</span>
      </h3>
      {s.boxes.length === 0 ? (
        <p class="compare-settings__hint">{b.empty}</p>
      ) : (
        <ol class="clip-list" aria-label={b.list}>
          {s.boxes.map((box, i) => (
            <li
              key={box.id}
              class={box.id === s.sel ? 'clip-list__item is-selected' : 'clip-list__item'}
            >
              <span class="clip-list__n">#{i + 1}</span>
              <button
                type="button"
                class="clip-list__pick"
                aria-pressed={box.id === s.sel}
                onClick={() => {
                  setView({ sel: box.id, selCut: null, tool: 'box' });
                  scrollToSource(box);
                }}
              >
                {/* De naam voor een schermlezer bevat de zichtbare tekst (WCAG 2.5.3). */}
                <span class="visually-hidden">{format(b.select, { n: i + 1 })}: </span>
                {`${box.x},${box.y} · ${box.w}×${box.h}`}
              </button>
              <IconButton
                icon="arrowUp"
                label={format(b.up, { n: i + 1 })}
                disabled={i === 0}
                onClick={() => moveInList(i, -1)}
              />
              <IconButton
                icon="arrowDown"
                label={format(b.down, { n: i + 1 })}
                disabled={i === s.boxes.length - 1}
                onClick={() => moveInList(i, 1)}
              />
              <IconButton
                icon="close"
                label={format(b.remove, { n: i + 1 })}
                onClick={() => removeBox(box.id)}
              />
            </li>
          ))}
        </ol>
      )}
      <div class="clip-row clip-row--buttons">
        <button
          type="button"
          class="button button--secondary"
          disabled={s.boxes.length === 0}
          data-tip={b.trimTip}
          onClick={trimBoxes}
        >
          {s.sel !== null ? b.trimOne : b.trimAll}
        </button>
        <button
          type="button"
          class="button button--secondary"
          disabled={s.boxes.length === 0}
          onClick={() =>
            commit(
              { boxes: [], cuts: [], sel: null, selCut: null, autoCuts: true },
              { before: getClipState(), message: { key: 'boxesCleared' } },
            )
          }
        >
          {b.clear}
        </button>
      </div>
      <Check
        label={b.autoTrim}
        checked={s.options.autoTrim}
        onChange={(checked) => setOption('autoTrim', checked)}
      />
      <p class="compare-settings__hint">{b.hint}</p>
    </section>
  );
}

function moveInList(index: number, step: -1 | 1) {
  const now = getClipState();
  commit(
    { boxes: swapBox(now.boxes, index, step) },
    { before: now, message: { key: 'boxMoved', values: { n: index + step + 1 } } },
  );
}

/**
 * Getalveld: een geldig getal tussen `min` en `max` telt meteen. Daarbuiten (zoals de "8" op weg
 * naar 85, bij een minimum van 40) gebeurt er nog niets; pas bij verlaten of Enter wordt het
 * begrensd. Een leeg of ongeldig veld krijgt dan de oude waarde terug.
 */
function NumberInput({
  id,
  value,
  min,
  max,
  disabled,
  onValue,
}: {
  id: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onValue: (value: number) => void;
}) {
  return (
    <input
      id={id}
      class="clip-number"
      type="number"
      min={min}
      max={max}
      value={value}
      disabled={disabled}
      onInput={(event) => {
        const v = parseFloat(event.currentTarget.value);
        if (Number.isFinite(v) && v >= min && v <= max) onValue(v);
      }}
      onChange={(event) => {
        const field = event.currentTarget;
        const v = parseFloat(field.value);
        const next = Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : value;
        // Ook in het veld zelf: is de waarde gelijk gebleven, dan tekent Preact het niet opnieuw.
        field.value = String(next);
        if (next !== value) onValue(next);
      }}
    />
  );
}

/** Een getal tussen `min` en `max`, met een label en eventueel een eenheid erachter. */
function NumberField({
  label,
  value,
  min,
  max,
  disabled,
  unit,
  onValue,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  unit?: string;
  onValue: (value: number) => void;
}) {
  const id = useId();
  return (
    <div class="clip-row">
      <label for={id}>{label}</label>
      <span class="clip-row__field">
        <NumberInput
          id={id}
          value={value}
          min={min}
          max={max}
          disabled={disabled}
          onValue={onValue}
        />
        {unit && <span class="clip-row__unit">{unit}</span>}
      </span>
    </div>
  );
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label class="compare-settings__check">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

/** Indeling: automatisch knippen, verhouding, kolommen, één of meer afbeeldingen, witruimtes. */
function LayoutPanel({ layout }: { layout: Layout | null }) {
  const { t } = useI18n();
  const l = t.clip.layout;
  const s = useClipState();
  const o = s.options;
  const ratioId = useId();
  const perImgId = useId();
  const ratioKey = RATIOS.find((r) => r.value === o.ratio)?.key ?? 'a4Landscape';
  return (
    <section class="compare-settings clip-section" aria-labelledby="clip-layout-heading">
      <h3 id="clip-layout-heading" class="clip-section__title">
        {l.title}
      </h3>
      <div class="clip-row">
        <label for={ratioId}>{l.ratio}</label>
        <select
          id={ratioId}
          class="convert__select"
          value={ratioKey}
          onChange={(event) => {
            const ratio = RATIOS.find((r) => r.key === event.currentTarget.value);
            if (ratio) setOption('ratio', ratio.value);
          }}
        >
          {RATIOS.map((r) => (
            <option key={r.key} value={r.key}>
              {l.ratios[r.key]}
            </option>
          ))}
        </select>
      </div>
      <Check
        label={l.exactRatio}
        checked={o.exactRatio}
        onChange={(checked) => setOption('exactRatio', checked)}
      />
      <NumberField
        label={l.cols}
        value={o.colsAuto && layout ? layout.cols.length : o.cols}
        min={1}
        max={60}
        disabled={o.colsAuto}
        onValue={(v) => setOption('cols', v)}
      />
      <Check
        label={l.colsAuto}
        checked={o.colsAuto}
        onChange={(checked) => setOption('colsAuto', checked)}
      />
      <fieldset class="clip-fieldset">
        <legend class="compare-settings__label">{l.output}</legend>
        <label class="compare-settings__check">
          <input
            type="radio"
            name="clip-mode"
            checked={o.mode === 'one'}
            onChange={() => setOption('mode', 'one')}
          />
          <span>{l.one}</span>
        </label>
        <label class="compare-settings__check">
          <input
            type="radio"
            name="clip-mode"
            checked={o.mode === 'many'}
            onChange={() => setOption('mode', 'many')}
          />
          <span>{l.many}</span>
        </label>
        <div class="clip-row clip-row--indent">
          <label for={perImgId} class="visually-hidden">
            {l.perImgLabel}
          </label>
          <span class="clip-row__field">
            <NumberInput
              id={perImgId}
              value={o.perImg}
              min={1}
              max={20}
              disabled={o.mode !== 'many'}
              onValue={(v) => setOption('perImg', v)}
            />
            <span class="clip-row__unit">{l.perImg}</span>
          </span>
        </div>
      </fieldset>
      <MoreSettings>
        <Check
          label={l.auto}
          checked={s.autoCuts}
          onChange={(checked) => commit({ autoCuts: checked }, { before: getClipState() })}
        />
        <NumberField
          label={l.gapCol}
          value={o.gapCol}
          min={0}
          max={500}
          unit={l.px}
          onValue={(v) => setOption('gapCol', v)}
        />
        <NumberField
          label={l.margin}
          value={o.margin}
          min={0}
          max={500}
          unit={l.px}
          onValue={(v) => setOption('margin', v)}
        />
        <NumberField
          label={l.gapBox}
          value={o.gapBox}
          min={0}
          max={500}
          unit={l.px}
          onValue={(v) => setOption('gapBox', v)}
        />
        <Check label={l.snap} checked={o.snap} onChange={(checked) => setOption('snap', checked)} />
        <Check
          label={l.trimTop}
          checked={o.trimTop}
          onChange={(checked) => setOption('trimTop', checked)}
        />
      </MoreSettings>
      {s.image && <CutsList />}
    </section>
  );
}

/** De knippen in volgorde: kiezen of weghalen, en opnieuw automatisch berekenen. */
function CutsList() {
  const { t } = useI18n();
  const c = t.clip.cuts;
  const s = useClipState();
  const cuts = sortedCuts(s.boxes, s.cuts);
  const index = new Map(s.boxes.map((b, i) => [b.id, i]));
  return (
    <>
      <h4 class="clip-section__subtitle">
        {c.title}{' '}
        <span class="clip-count">
          {cuts.length}
          {s.boxes.length > 0 && ` · ${s.autoCuts ? c.auto : c.manual}`}
        </span>
      </h4>
      {cuts.length === 0 ? (
        <p class="compare-settings__hint">{s.boxes.length > 0 ? c.none : '—'}</p>
      ) : (
        <ol class="clip-list" aria-label={c.list}>
          {cuts.map((cut, i) => (
            <li
              key={cut.id}
              class={cut.id === s.selCut ? 'clip-list__item is-selected' : 'clip-list__item'}
            >
              <span class="clip-list__n">✂{i + 1}</span>
              <button
                type="button"
                class="clip-list__pick"
                aria-pressed={cut.id === s.selCut}
                onClick={() => {
                  setView({ selCut: cut.id, sel: null });
                  const box = s.boxes.find((b) => b.id === cut.b);
                  if (box) scrollToSource({ x: box.x, y: cut.sy - 50, w: box.w, h: 100 });
                }}
              >
                <span class="visually-hidden">{format(c.select, { n: i + 1 })}: </span>
                {format(c.item, { box: (index.get(cut.b) ?? 0) + 1, y: cut.sy })}
              </button>
              <IconButton
                icon="close"
                label={format(c.remove, { n: i + 1 })}
                onClick={() => removeCut(cut.id)}
              />
            </li>
          ))}
        </ol>
      )}
      <div class="clip-row clip-row--buttons">
        <button
          type="button"
          class="button button--secondary"
          disabled={s.boxes.length === 0}
          onClick={() =>
            commit({ autoCuts: true }, { before: getClipState(), message: { key: 'recalculated' } })
          }
        >
          {c.recalc}
        </button>
      </div>
    </>
  );
}

/** De instellingen in "Meer instellingen": de teller in de kop telt alleen deze keuzes. */
const MORE_OPTIONS = ['gapCol', 'margin', 'gapBox', 'snap', 'trimTop'] as const;

/**
 * Zelden gebruikte instellingen van Indeling, in een blok dat in- en uitklapt (standaard dicht; open
 * of dicht wordt onthouden). Wijkt er een af van de standaard, dan staat dat in de kop, zodat er
 * nooit ongemerkt iets anders ingesteld is. "Knippen automatisch plaatsen" telt niet mee: of de
 * knippen automatisch zijn, staat al bij Knippen.
 */
function MoreSettings({ children }: { children: ComponentChildren }) {
  const { t } = useI18n();
  const l = t.clip.layout;
  const { options } = useClipState();
  const [open, setOpen] = useState(moreOpen);
  const changed = MORE_OPTIONS.filter((key) => options[key] !== DEFAULT_OPTIONS[key]).length;
  return (
    <details
      class="clip-more"
      open={open}
      onToggle={(event) => {
        const now = event.currentTarget.open;
        setOpen(now);
        rememberMoreOpen(now);
      }}
    >
      <summary class="clip-more__title">
        {l.more}
        {changed > 0 && (
          <span class="clip-count">
            {format(changed === 1 ? l.changedOne : l.changedOther, { n: changed })}
          </span>
        )}
      </summary>
      <div class="clip-more__body">{children}</div>
    </details>
  );
}

/** Uitvoer: formaat, kwaliteit (niet bij PNG) en schaal. */
function OutputPanel() {
  const { t } = useI18n();
  const out = t.clip.output;
  const { options: o } = useClipState();
  const formatId = useId();
  const scaleId = useId();
  return (
    <section class="compare-settings clip-section" aria-labelledby="clip-output-heading">
      <h3 id="clip-output-heading" class="clip-section__title">
        {out.title}
      </h3>
      <div class="clip-row">
        <label for={formatId}>{out.format}</label>
        <select
          id={formatId}
          class="convert__select"
          value={o.format}
          onChange={(event) => setOption('format', event.currentTarget.value as ImageFormat)}
        >
          {(Object.keys(FORMATS) as ImageFormat[]).map((f) => (
            <option key={f} value={f}>
              {out.formats[f]}
            </option>
          ))}
        </select>
      </div>
      {o.format === 'pdf' && (
        <>
          <p class="compare-settings__hint">{out.pdfHint}</p>
          <Check
            label={out.ocr}
            checked={o.ocr}
            onChange={(checked) => setOption('ocr', checked)}
          />
          {o.ocr && <p class="compare-settings__hint">{out.ocrHint}</p>}
        </>
      )}
      {o.format !== 'png' && o.format !== 'pdf' && (
        <NumberField
          label={out.quality}
          value={o.quality}
          min={40}
          max={100}
          unit="%"
          onValue={(v) => setOption('quality', v)}
        />
      )}
      <div class="clip-row">
        <label for={scaleId}>{out.scale}</label>
        <select
          id={scaleId}
          class="convert__select"
          value={String(o.scale)}
          onChange={(event) => setOption('scale', Number(event.currentTarget.value))}
        >
          {SCALES.map((scale) => (
            <option key={scale} value={String(scale)}>
              {`${Math.round(scale * 100)} %`}
            </option>
          ))}
        </select>
      </div>
      <CaptionFields />
    </section>
  );
}

/** De bronvermelding: aan of uit, en de velden (alleen te zien als hij aan staat). */
function CaptionFields() {
  const { t } = useI18n();
  const cap = t.clip.caption;
  const s = useClipState();
  const urlId = useId();
  const dateId = useId();
  const noteId = useId();
  const hintId = useId();
  return (
    <>
      <Check
        label={cap.toggle}
        checked={s.options.caption}
        onChange={(checked) => setOption('caption', checked)}
      />
      {/* Uit: de velden weg in plaats van grijs, dat scheelt een flink stuk van het linkervak. */}
      {s.image && s.options.caption && (
        <fieldset class="clip-fieldset clip-caption" aria-describedby={hintId}>
          <legend class="visually-hidden">{cap.toggle}</legend>
          <div class="clip-row clip-row--stack">
            <label for={urlId}>{cap.url}</label>
            <input
              id={urlId}
              class="clip-text"
              type="url"
              placeholder="https://…"
              spellcheck={false}
              value={s.source.url}
              onInput={(event) => setSource({ url: event.currentTarget.value })}
            />
          </div>
          <div class="clip-row">
            <label for={dateId}>{cap.date}</label>
            <input
              id={dateId}
              class="clip-text clip-text--date"
              type="date"
              value={s.source.date}
              onInput={(event) => setSource({ date: event.currentTarget.value })}
            />
          </div>
          <div class="clip-row clip-row--stack">
            <label for={noteId}>{cap.note}</label>
            <input
              id={noteId}
              class="clip-text"
              type="text"
              placeholder={cap.notePlaceholder}
              value={s.source.note}
              onInput={(event) => setSource({ note: event.currentTarget.value })}
            />
          </div>
          <Check
            label={cap.fileName}
            checked={s.options.captionFileName}
            onChange={(checked) => setOption('captionFileName', checked)}
          />
          <p id={hintId} class="compare-settings__hint">
            {cap.hint}
          </p>
        </fieldset>
      )}
    </>
  );
}

/**
 * Maakt het blok van de bronvermelding voor afbeelding i van n, in de taal van de app, met de
 * velden van deze screenshot en het tijdstip van nu.
 */
function useCaption(): (w: number, index: number, count: number) => CaptionBlock {
  const { t, language } = useI18n();
  const cap = t.clip.caption;
  const texts = {
    source: cap.source,
    date: cap.dateLine,
    note: cap.noteLine,
    file: cap.file,
    made: cap.made,
    image: cap.image,
  };
  const measure = canvasMeasure();
  return (w, index, count) => {
    const now = getClipState();
    const input = {
      ...now.source,
      fileName: now.options.captionFileName && now.image ? now.image.name : null,
      made: new Date(),
    };
    return captionBlock(
      w,
      now.options.margin,
      captionParts(input, texts, language, index, count),
      measure,
    );
  };
}

/** Past een project niet bij de geopende screenshot (maat of bestand), dan eerst vragen. */
function MismatchDialog() {
  const { t } = useI18n();
  const pr = t.clip.project;
  const { mismatch, image } = useClipState();
  if (!mismatch || !image) return null;
  const src = mismatch.project.bron ?? { naam: '', W: 0, H: 0 };
  const text =
    mismatch.reason === 'size'
      ? format(pr.mismatchSize, { name: src.naam, w: src.W, h: src.H, W: image.W, H: image.H })
      : format(pr.mismatchSha, { name: src.naam });
  return (
    <ConfirmDialog
      title={pr.mismatchTitle}
      text={text}
      cancel={pr.cancel}
      confirm={pr.apply}
      onCancel={() => answerMismatch(false)}
      onConfirm={() => answerMismatch(true)}
    />
  );
}
