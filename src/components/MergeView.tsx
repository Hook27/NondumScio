import { useState } from 'preact/hooks';
import { SaveBusy, SaveStopped, useRedactionProgress } from './SaveBusy';
import { useDocument } from '../document/DocumentContext';
import { useUndoShortcuts } from '../document/useUndoShortcuts';
import { useI18n } from '../i18n/LanguageContext';
import { format } from '../i18n/format';
import { outlinesOf } from '../outline/outline';
import {
  PdfSaveError,
  buildPdf,
  downloadPdf,
  editedFileName,
  readSources,
  type SaveErrorCode,
} from '../pdf/save';
import {
  FileList,
  FilesToolbar,
  ResultPane,
  defaultBookmarkTitle,
  useFilePicking,
} from './FilesParts';
import { Icon } from './Icon';
import { SaveDialog } from './SaveDialog';
import { useSaveJob } from './useSaveJob';
import { useUnlock } from './useUnlock';
import { Split, useInfo } from './WorkspaceParts';

type SaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'stopped' }
  | { status: 'saved'; fileName: string }
  | { status: 'error'; code: SaveErrorCode };

/**
 * Samenvoegen: de bestanden in volgorde, met omhoog, omlaag en weghalen, bestanden
 * toevoegen, en het resultaat als één PDF downloaden. Werkt op dezelfde stand als
 * Pagina's: wat je daar doet, zie je hier, en andersom.
 */
export function MergeView() {
  const {
    doc,
    pages,
    activeSources,
    annotations,
    redaction,
    watermarkPlan,
    undo,
    redo,
    unsaved,
    beginSave,
    bookmarks,
    setBookmarksOn,
    setBookmarksKeep,
    unlockApproved,
  } = useDocument();
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  const [save, setSave] = useState<SaveState>({ status: 'idle' });
  const job = useSaveJob();
  const [askUnlock, unlockDialog] = useUnlock();
  const redactionProgress = useRedactionProgress();
  useUndoShortcuts(undo, redo);
  const { picking, pickingSource, showPicker } = useFilePicking();
  const info = useInfo(
    <>
      <p>{t.merge.hint}</p>
      <p>{t.merge.pagesHint}</p>
      <p>{t.merge.bookmarksHint}</p>
    </>,
  );

  const first = activeSources[0];
  const suggestion = first ? editedFileName(first.name, t.merge.suffix) : '';
  // De titel van de bladwijzer voor een bestand: eigen titel, anders de naam zonder .pdf.
  const titleOf = (id: number, name: string) =>
    bookmarks.titles.get(id)?.trim() || defaultBookmarkTitle(name);

  const saveAs = async (fileName: string) => {
    setAsking(false);
    setSave({ status: 'saving' });
    const progress = redactionProgress.start();
    const saved = beginSave();
    const outcome = await job.run(async (signal) => {
      const files = new Map(
        (doc.status === 'ready' ? doc.sources : []).map((source) => [source.id, source.file]),
      );
      const options = {
        annotations,
        watermark: watermarkPlan,
        redaction: { ...redaction, ...progress },
        signal,
        ...(bookmarks.keep
          ? { outlines: await outlinesOf(activeSources) }
          : { dropBookmarks: true }),
        ...(bookmarks.on
          ? {
              bookmarks: activeSources.map((source) => ({
                doc: source.id,
                title: titleOf(source.id, source.name),
              })),
            }
          : {}),
      };
      const sources = await readSources(files, pages, { unlock: unlockApproved, signal });
      return buildPdf(sources, pages, options);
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

  return (
    <Split
      tools={
        <div class="merge">
          <FileList picking={picking} onPick={showPicker} bookmarkFields />

          <label class="merge-option">
            <input
              type="checkbox"
              checked={bookmarks.on}
              onChange={(event) => setBookmarksOn(event.currentTarget.checked)}
            />
            {t.merge.bookmarks}
          </label>
          <label class="merge-option">
            <input
              type="checkbox"
              checked={bookmarks.keep}
              onChange={(event) => setBookmarksKeep(event.currentTarget.checked)}
            />
            {t.merge.keepBookmarks}
          </label>

          <FilesToolbar label={t.merge.actions}>
            <button
              type="button"
              class="button"
              disabled={save.status === 'saving' || !first}
              onClick={() => askUnlock(pages, () => setAsking(true))}
            >
              <Icon name="download" />
              {save.status === 'saving' ? t.pages.saving : t.merge.download}
            </button>
          </FilesToolbar>

          <div class="tools-status">
            <p class="page-editor__status">{unsaved ? t.pages.unsaved : ''}</p>
            {info.button}
          </div>
          {info.panel}
          {save.status === 'saving' && (
            <SaveBusy text={redactionProgress.text ?? t.pages.saving} onStop={job.stop} />
          )}
          {save.status === 'stopped' && <SaveStopped />}
          {save.status === 'saved' && (
            <p class="page-editor__saved" role="status">
              {format(t.pages.saved, { name: save.fileName })}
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
              title={t.merge.saveTitle}
              suggestion={suggestion}
              onConfirm={(fileName) => void saveAs(fileName)}
              onCancel={() => setAsking(false)}
            />
          )}
        </div>
      }
      view={<ResultPane pickingSource={pickingSource} onPick={showPicker} />}
    />
  );
}
