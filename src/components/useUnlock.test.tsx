// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentProvider } from '../document/DocumentContext';
import { messages, type Language } from '../i18n';
import { LanguageProvider } from '../i18n/LanguageContext';
import type { LoadedPdf } from '../pdf/loader';
import {
  PdfSaveError,
  buildParts,
  buildPdf,
  downloadFile,
  downloadPdf,
  readSources,
} from '../pdf/save';
import { giveAnnotatePagesWidth } from './testLayout';
import { confirmSave } from './testSave';
import { Workspace, type WorkspaceMode } from './Workspace';

giveAnnotatePagesWidth();

// `readSources` leest hier niets: alleen welke bestanden van hun beveiliging af mogen, telt.
vi.mock('../pdf/save', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../pdf/save')>()),
  readSources: vi.fn(async () => new Map()),
  buildPdf: vi.fn(async () => new Uint8Array([1])),
  buildParts: vi.fn(
    async (
      _sources: unknown,
      parts: unknown[],
      _progress?: unknown,
      _annotations?: unknown,
      _redaction?: unknown,
      onPart?: (bytes: Uint8Array, index: number) => void,
    ) => {
      parts.forEach((_, i) => onPart?.(new Uint8Array([1]), i));
      return [];
    },
  ),
  downloadPdf: vi.fn(),
  downloadFile: vi.fn(),
}));

const nl = messages.nl;

/** Een nep-PDF van twee pagina's; met "slot" in de inhoud beveiligd, met "getekend" ondertekend. */
function fakeLoad(bytes: Uint8Array): Promise<LoadedPdf> {
  const text = new TextDecoder().decode(bytes);
  const page = {
    rotate: 0,
    getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
    cleanup: () => {},
  };
  const pdf = {
    numPages: 2,
    getPage: async () => page,
    getMetadata: async () => ({
      info: { EncryptFilterName: text.includes('slot') ? 'Standard' : null },
    }),
    getSignatures: async () => (text.includes('getekend') ? [{}] : null),
  };
  return Promise.resolve({ pdf: pdf as unknown as PDFDocumentProxy, pageCount: 2 });
}

const file = (name: string, content = '') => new File([`%PDF-1.7 ${content}`], name);
const LOCKED = file('rapport.pdf', 'slot');
const SIGNED = file('contract.pdf', 'slot getekend');
/** Ondertekend, maar niet beveiligd. */
const ONLY_SIGNED = file('akte.pdf', 'getekend');
const PLAIN = file('gewoon.pdf');

async function open(files: File[], start: WorkspaceMode = 'pages', language: Language = 'nl') {
  const tree = (mode: WorkspaceMode) => (
    <LanguageProvider initial={language}>
      <DocumentProvider load={fakeLoad} unload={() => {}}>
        <Workspace mode={mode} />
      </DocumentProvider>
    </LanguageProvider>
  );
  const view = render(tree(start));
  const choose = async () => {
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } });
    await waitFor(() => expect(document.querySelector('.merge-list__name')).toBeTruthy());
  };
  await choose();
  /** Naar een andere taak, zoals via het menu: het document blijft open. */
  const go = (mode: WorkspaceMode) => view.rerender(tree(mode));
  return { go, choose };
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const question = () => screen.queryByRole('dialog', { name: nl.unlock.title });
const warning = () => screen.queryByRole('dialog', { name: nl.signature.title });
const nameDialog = () => screen.queryByLabelText(nl.saveDialog.label);
/** De alinea's van het venster. */
const text = () =>
  [...screen.getByRole('dialog').querySelectorAll('.confirm-dialog__text p')].map(
    (p) => p.textContent,
  );
const agree = () => click(nl.unlock.confirm);
/** De nummers van de bestanden waarvan de beveiliging er bij de laatste opslag af mocht. */
const unlocked = () => [...(vi.mocked(readSources).mock.calls.at(-1)![2]!.unlock ?? [])];

beforeEach(() => {
  for (const mock of [readSources, buildPdf, buildParts, downloadPdf, downloadFile]) {
    vi.mocked(mock).mockClear();
  }
});
afterEach(() => cleanup());

describe('Beveiliging verwijderen en opslaan', () => {
  it('vraagt het eerst, dan pas de naam, en daarna niet meer voor dit bestand', async () => {
    await open([LOCKED]);
    click(nl.pages.save);
    expect(nameDialog()).toBeNull();
    expect(text()).toEqual([
      'rapport.pdf is beveiligd tegen wijzigen. Opslaan kan alleen zonder die beveiliging. Je origineel blijft ongewijzigd.',
      'Doe dit alleen als je het document mag aanpassen.',
    ]);

    agree();
    expect(question()).toBeNull();
    confirmSave();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(downloadPdf).mock.calls[0]![1]).toBe('rapport (bewerkt).pdf');
    expect(unlocked()).toEqual([1]);

    click(nl.pages.save);
    expect(question()).toBeNull();
    expect(nameDialog()).toBeTruthy();
  });

  it('Annuleren en Escape doen niets, en de volgende keer komt de vraag terug', async () => {
    await open([LOCKED]);
    click(nl.pages.save);
    click(nl.saveDialog.cancel);
    expect(question()).toBeNull();
    expect(nameDialog()).toBeNull();

    click(nl.pages.save);
    fireEvent(question()!, new Event('cancel', { cancelable: true }));
    expect(question()).toBeNull();
    expect(nameDialog()).toBeNull();

    click(nl.pages.save);
    expect(question()).toBeTruthy();
    expect(readSources).not.toHaveBeenCalled();
  });

  it('een gewone PDF: geen vraag, en er gaat niets van af', async () => {
    await open([PLAIN]);
    click(nl.pages.save);
    expect(question()).toBeNull();
    confirmSave();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    expect(unlocked()).toEqual([]);
  });

  it('meldt bij een handtekening dat die niet meer geldig is', async () => {
    await open([SIGNED]);
    click(nl.pages.save);
    expect(text()).toHaveLength(3);
    expect(text()[1]).toBe(nl.unlock.signedOne);
  });

  it('noemt bij meer bestanden alleen de beveiligde, en vraagt later alleen om een nieuw', async () => {
    await open([PLAIN, LOCKED, SIGNED], 'merge');
    click(nl.merge.download);
    expect(text()).toEqual([
      'Deze bestanden zijn beveiligd tegen wijzigen: rapport.pdf, contract.pdf. Opslaan kan alleen zonder die beveiliging. Je originelen blijven ongewijzigd.',
      'Met een digitale handtekening: contract.pdf. Die is in het nieuwe bestand niet meer geldig.',
      'Doe dit alleen als je de documenten mag aanpassen.',
    ]);
    agree();
    confirmSave();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    expect(unlocked()).toEqual([2, 3]);

    fireEvent.change(document.querySelector('input[type="file"][multiple]')!, {
      target: { files: [file('nieuw.pdf', 'slot')] },
    });
    await waitFor(() => expect(document.querySelectorAll('.merge-list__name')).toHaveLength(4));
    click(nl.merge.download);
    expect(text()[0]).toMatch(/^nieuw\.pdf is beveiligd/);
  });

  it('Uitpakken: alleen vragen als er een pagina uit een beveiligd bestand bij is', async () => {
    await open([PLAIN, LOCKED]);
    const options = screen.getAllByRole('option');
    fireEvent.click(options[0]!);
    click(nl.pages.extract);
    expect(question()).toBeNull();
    fireEvent.click(within(screen.getByRole('dialog')).getByText(nl.saveDialog.cancel));

    fireEvent.click(options[3]!);
    click(nl.pages.extract);
    expect(question()).toBeTruthy();
    agree();
    confirmSave();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(downloadPdf).mock.calls[0]![1]).toBe("gewoon (pagina's 4).pdf");
  });

  it('ja geldt in elke taak, tot je het bestand sluit', async () => {
    const { go, choose } = await open([LOCKED], 'edit');
    click(nl.pages.save);
    agree();
    click(nl.saveDialog.cancel);
    for (const mode of ['redact', 'pages'] as const) {
      go(mode);
      click(nl.pages.save);
      expect(question()).toBeNull();
      click(nl.saveDialog.cancel);
    }

    click(nl.document.close);
    await choose();
    click(nl.pages.save);
    expect(question()).toBeTruthy();
  });

  it.each(['edit', 'redact'] as const)('vraagt het ook bij %s', async (mode) => {
    await open([LOCKED], mode);
    click(nl.pages.save);
    agree();
    confirmSave();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    expect(unlocked()).toEqual([1]);
  });

  it('Splitsen: bij de ZIP eerst de vraag, dan de naam', async () => {
    await open([LOCKED], 'split');
    fireEvent.click(screen.getByRole('button', { name: /ZIP/ }));
    agree();
    expect(downloadFile).not.toHaveBeenCalled();
    confirmSave();
    await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1));
    expect(unlocked()).toEqual([1]);
  });

  it('Splitsen: bij één deel de vraag, en meteen daarna de download', async () => {
    await open([PLAIN, LOCKED], 'split');
    const download = (n: number) =>
      fireEvent.click(
        within(screen.getByRole('table', { name: nl.split.table.label }))
          .getAllByRole('row')
          [n]!.querySelector('button[aria-label*="ownload"]')!,
      );
    // Deel 1 komt uit het gewone bestand.
    download(1);
    expect(question()).toBeNull();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));

    await screen.findByRole('status');
    download(4);
    expect(question()).toBeTruthy();
    click(nl.saveDialog.cancel);
    expect(downloadPdf).toHaveBeenCalledTimes(1);

    download(4);
    agree();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(2));
    expect(unlocked()).toEqual([2]);
  });

  it('mislukt het verwijderen, dan een melding en geen download', async () => {
    vi.mocked(readSources).mockRejectedValueOnce(new PdfSaveError('unlock'));
    await open([LOCKED]);
    click(nl.pages.save);
    agree();
    confirmSave();
    expect((await screen.findByRole('alert')).textContent).toBe(nl.pages.errors.unlock);
    expect(downloadPdf).not.toHaveBeenCalled();
  });

  it('ook in het Engels', async () => {
    await open([SIGNED], 'pages', 'en');
    click(messages.en.pages.save);
    const dialog = screen.getByRole('dialog', { name: messages.en.unlock.title });
    expect(dialog.textContent).toContain('contract.pdf is protected against changes.');
    expect(within(dialog).getByRole('button', { name: 'Remove and save' })).toBeTruthy();
  });
});

describe('Ondertekend zonder beveiliging', () => {
  it('waarschuwt eerst, dan pas de naam, en daarna niet meer voor dit bestand', async () => {
    const { go, choose } = await open([ONLY_SIGNED]);
    click(nl.pages.save);
    expect(warning()).toBeTruthy();
    expect(nameDialog()).toBeNull();
    expect(text()).toEqual([
      'akte.pdf heeft een digitale handtekening. Die is in het nieuwe bestand niet meer geldig. Je origineel blijft ongewijzigd.',
    ]);
    click(nl.saveDialog.cancel);
    expect(screen.queryByRole('dialog')).toBeNull();

    click(nl.pages.save);
    click(nl.signature.confirm);
    confirmSave();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    // Er is geen beveiliging: het bestand gaat dus niet langs qpdf.
    expect(unlocked()).toEqual([]);

    go('edit');
    click(nl.pages.save);
    expect(warning()).toBeNull();
    click(nl.saveDialog.cancel);

    click(nl.document.close);
    await choose();
    click(nl.pages.save);
    expect(warning()).toBeTruthy();
  });

  it('meer ondertekende bestanden: noemt ze allemaal, en het gewone niet', async () => {
    await open([PLAIN, ONLY_SIGNED, file('brief.pdf', 'getekend')], 'merge');
    click(nl.merge.download);
    expect(warning()).toBeTruthy();
    expect(text()).toEqual([
      'Deze bestanden hebben een digitale handtekening: akte.pdf, brief.pdf. Die is in het nieuwe bestand niet meer geldig. Je originelen blijven ongewijzigd.',
    ]);
  });

  it('samen met een beveiligd bestand: één venster, en alleen dat bestand gaat van slot', async () => {
    await open([ONLY_SIGNED, LOCKED], 'merge');
    click(nl.merge.download);
    expect(question()).toBeTruthy();
    expect(text()).toEqual([
      'rapport.pdf is beveiligd tegen wijzigen. Opslaan kan alleen zonder die beveiliging. Je origineel blijft ongewijzigd.',
      'Met een digitale handtekening: akte.pdf. Die is in het nieuwe bestand niet meer geldig.',
      'Doe dit alleen als je de documenten mag aanpassen.',
    ]);
    agree();
    confirmSave();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    expect(unlocked()).toEqual([2]);

    click(nl.merge.download);
    expect(nameDialog()).toBeTruthy();
  });

  it('ook in het Engels', async () => {
    await open([ONLY_SIGNED], 'pages', 'en');
    click(messages.en.pages.save);
    const dialog = screen.getByRole('dialog', { name: 'Save without a valid signature?' });
    expect(dialog.textContent).toContain('akte.pdf has a digital signature.');
    expect(within(dialog).getByRole('button', { name: 'Save anyway' })).toBeTruthy();
  });
});
