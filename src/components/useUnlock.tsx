import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { useDocument } from '../document/DocumentContext';
import { useI18n } from '../i18n/LanguageContext';
import { format } from '../i18n/format';
import type { PageItem } from '../pages/plan';
import { ConfirmDialog } from './ConfirmDialog';

/** Een beveiligd bestand waarvan de beveiliging eraf moet om te kunnen opslaan. */
export type LockedFile = { id: number; name: string; signed: boolean };

/**
 * Vraagt vóór het opslaan of de beveiliging van een PDF eraf mag, één keer per geopend bestand.
 * `ask(files, next)` gaat meteen door met `next` als er niets (meer) te vragen valt; anders komt
 * eerst het venster `dialog`. Annuleren doet niets, dus ook geen download. `approved` onthoudt waar
 * ja op gezegd is en gaat mee naar `readSources`, dat alleen die bestanden van hun beveiliging
 * ontdoet. Het blijft steeds hetzelfde object: `next` ziet zo ook wat net is goedgekeurd.
 */
export function useUnlockDialog(
  approved: Set<number>,
): [ask: (files: readonly LockedFile[], next: () => void) => void, dialog: ComponentChildren] {
  const { t } = useI18n();
  const [request, setRequest] = useState<{
    files: readonly LockedFile[];
    next: () => void;
  } | null>(null);

  const ask = (files: readonly LockedFile[], next: () => void) => {
    const open = files.filter((file) => !approved.has(file.id));
    if (open.length === 0) next();
    else setRequest({ files: open, next });
  };

  const text = (files: readonly LockedFile[]) => {
    const u = t.unlock;
    const names = (list: readonly LockedFile[]) => list.map((file) => file.name).join(', ');
    const signed = files.filter((file) => file.signed);
    if (files.length === 1) {
      return [
        format(u.lockedOne, { name: names(files) }),
        ...(signed.length > 0 ? [u.signedOne] : []),
        u.allowedOne,
      ];
    }
    return [
      format(u.lockedOther, { names: names(files) }),
      ...(signed.length > 0 ? [format(u.signedOther, { names: names(signed) })] : []),
      u.allowedOther,
    ];
  };

  const dialog = request && (
    <ConfirmDialog
      title={t.unlock.title}
      text={text(request.files)}
      cancel={t.saveDialog.cancel}
      confirm={t.unlock.confirm}
      onCancel={() => setRequest(null)}
      onConfirm={() => {
        for (const file of request.files) approved.add(file.id);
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
  const { sourceOf, unlockApproved } = useDocument();
  const [askFiles, dialog] = useUnlockDialog(unlockApproved);
  const ask = (pages: readonly PageItem[], next: () => void) => {
    const locked = new Map<number, LockedFile>();
    for (const page of pages) {
      const source = sourceOf(page);
      if (!source?.protection) continue;
      locked.set(source.id, {
        id: source.id,
        name: source.name,
        signed: source.protection.signed,
      });
    }
    askFiles([...locked.values()], next);
  };
  return [ask, dialog];
}
