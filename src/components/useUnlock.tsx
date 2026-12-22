import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { useDocument } from '../document/DocumentContext';
import { useI18n } from '../i18n/LanguageContext';
import { format } from '../i18n/format';
import type { PageItem } from '../pages/plan';
import type { Protection } from '../pdf/protection';
import { ConfirmDialog } from './ConfirmDialog';

/** Een beveiligd of ondertekend bestand: daarvan gaat bij het opslaan iets verloren. */
export type ProtectedFile = { id: number; name: string } & Protection;

/**
 * Vraagt vóór het opslaan of de beveiliging van een PDF eraf mag, en waarschuwt dat een digitale
 * handtekening ongeldig wordt; één keer per geopend bestand. `ask(files, next)` gaat meteen door
 * met `next` als er niets (meer) te vragen valt; anders komt eerst het venster `dialog`. Annuleren
 * doet niets, dus ook geen download.
 *
 * Waar ja op gezegd is, blijft bewaard: beveiligde bestanden in `unlockApproved`, dat meegaat naar
 * `readSources` (alleen die bestanden gaan langs qpdf), en bestanden met alleen een handtekening in
 * `signedApproved`. Het blijven steeds dezelfde objecten: `next` ziet zo ook wat net is goedgekeurd.
 */
export function useUnlockDialog(
  unlockApproved: Set<number>,
  signedApproved: Set<number>,
): [ask: (files: readonly ProtectedFile[], next: () => void) => void, dialog: ComponentChildren] {
  const { t } = useI18n();
  const [request, setRequest] = useState<{
    files: readonly ProtectedFile[];
    next: () => void;
  } | null>(null);
  const approvedFor = (file: ProtectedFile) => (file.locked ? unlockApproved : signedApproved);

  const ask = (files: readonly ProtectedFile[], next: () => void) => {
    const open = files.filter((file) => !approvedFor(file).has(file.id));
    if (open.length === 0) next();
    else setRequest({ files: open, next });
  };

  /** De teksten van het venster: over de beveiliging, of als die er niet is over de handtekening. */
  const wording = (files: readonly ProtectedFile[]) => {
    const names = (list: readonly ProtectedFile[]) => list.map((file) => file.name).join(', ');
    const locked = files.filter((file) => file.locked);
    const signed = files.filter((file) => file.signed);
    if (locked.length === 0) {
      const { title, one, other, confirm } = t.signature;
      const text =
        signed.length === 1
          ? format(one, { name: names(signed) })
          : format(other, { names: names(signed) });
      return { title, text, confirm };
    }
    const u = t.unlock;
    const single = files.length === 1;
    const text = [
      locked.length === 1
        ? format(u.lockedOne, { name: names(locked) })
        : format(u.lockedOther, { names: names(locked) }),
      single ? u.allowedOne : u.allowedOther,
    ];
    if (signed.length > 0) {
      text.splice(1, 0, single ? u.signedOne : format(u.signedOther, { names: names(signed) }));
    }
    return { title: u.title, text, confirm: u.confirm };
  };

  const dialog = request && (
    <ConfirmDialog
      {...wording(request.files)}
      cancel={t.saveDialog.cancel}
      onCancel={() => setRequest(null)}
      onConfirm={() => {
        for (const file of request.files) approvedFor(file).add(file.id);
        setRequest(null);
        request.next();
      }}
    />
  );
  return [ask, dialog];
}

/**
 * Zoals `useUnlockDialog`, voor de taken met een geopend document: `ask(pages, next)` vraagt het
 * voor de bestanden waar deze pagina's uit komen.
 */
export function useUnlock(): [
  ask: (pages: readonly PageItem[], next: () => void) => void,
  dialog: ComponentChildren,
] {
  const { sourceOf, unlockApproved, signedApproved } = useDocument();
  const [askFiles, dialog] = useUnlockDialog(unlockApproved, signedApproved);
  const ask = (pages: readonly PageItem[], next: () => void) => {
    const files = new Map<number, ProtectedFile>();
    for (const page of pages) {
      const source = sourceOf(page);
      if (!source?.protection) continue;
      files.set(source.id, { id: source.id, name: source.name, ...source.protection });
    }
    askFiles([...files.values()], next);
  };
  return [ask, dialog];
}
