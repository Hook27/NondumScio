// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentProvider } from '../document/DocumentContext';
import { messages } from '../i18n';
import { format } from '../i18n/format';
import { LanguageProvider } from '../i18n/LanguageContext';
import type { LoadedPdf } from '../pdf/loader';
import type { PageText } from '../search/pageText';
import { ocrWordsToPageText, textItemsToPageText } from '../search/textLayer';
import { Workspace } from './Workspace';
import { giveAnnotatePagesWidth } from './testLayout';

giveAnnotatePagesWidth();

/** Wat de nepbron per pagina (vanaf 0) aan tekst en aan herkende tekst geeft. */
const fake = vi.hoisted(() => ({
  texts: {} as Record<number, PageText>,
  scans: {} as Record<number, PageText>,
  empty: undefined as PageText | undefined,
  calls: [] as string[],
}));

vi.mock('../search/source', () => ({
  openPageSource: () => ({
    text: async (page: { source: number }) => fake.texts[page.source] ?? fake.empty!,
    ocr: async (page: { source: number }) => {
      fake.calls.push(`ocr ${page.source}`);
      return fake.scans[page.source] ?? fake.empty!;
    },
    close: () => {},
  }),
}));

const nl = messages.nl;
const s = nl.redact.search;

function fakeLoad(bytes: Uint8Array): Promise<LoadedPdf> {
  const pageCount = Number(/%PDF-1\.7 (\d+)/.exec(new TextDecoder().decode(bytes))?.[1] ?? 1);
  const page = {
    rotate: 0,
    getViewport: ({ scale, rotation = 0 }: { scale: number; rotation?: number }) => {
      const sideways = rotation === 90 || rotation === 270;
      return { width: (sideways ? 842 : 595) * scale, height: (sideways ? 595 : 842) * scale };
    },
    render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
    cleanup: () => {},
  };
  const pdf = { numPages: pageCount, getPage: async () => page } as unknown as PDFDocumentProxy;
  return Promise.resolve({ pdf, pageCount });
}

const SIZE = { width: 595, height: 842 };
const toBase = (x: number, y: number): [number, number] => [x, SIZE.height - y];
const textOf = (...lines: string[]) =>
  textItemsToPageText(
    lines.map((str, i) => ({
      str,
      transform: [12, 0, 0, 12, 50, 700 - i * 20] as number[],
      width: str.length * 6,
      height: 12,
      hasEOL: true,
    })),
    toBase,
    SIZE,
  );

const LONG = 'Dit is gewoon een regel met genoeg tekst erin';

async function setup(pages = 3) {
  render(
    <LanguageProvider initial="nl">
      <DocumentProvider load={fakeLoad} unload={() => {}}>
        <Workspace mode="redact" />
      </DocumentProvider>
    </LanguageProvider>,
  );
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [new File([`%PDF-1.7 ${pages}\n`], 'rapport.pdf')] },
  });
  await screen.findByRole('list', { name: nl.edit.pages });
  // Wachten tot de effecten gelopen hebben (zie AnnotateView.test.tsx): een teken, geen vaste tijd.
  await waitFor(() =>
    expect(document.querySelectorAll('.annotate-page[data-rendered="true"]')).toHaveLength(pages),
  );
}

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const terms = () => screen.getByLabelText(s.terms) as HTMLTextAreaElement;
const search = async (text: string) => {
  fireEvent.input(terms(), { target: { value: text } });
  fireEvent.click(button(s.find));
};
const shapes = () => document.querySelectorAll('[data-annotation]');
/** De vinkjes in de lijst met treffers, van boven naar beneden. */
const listChecks = () =>
  [
    ...screen
      .getByRole('list', { name: s.list })
      .querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
  ].map((box) => box.checked);
const candidates = () => document.querySelectorAll('[data-candidate]');

beforeEach(() => {
  fake.empty = textOf();
  fake.texts = {
    0: textOf(LONG, 'Het geheim is hier'),
    1: textOf(LONG, 'Mail jan@voorbeeld.nl graag, het geheim blijft'),
    2: fake.empty,
  };
  fake.scans = {};
  fake.calls = [];
});

afterEach(() => cleanup());

describe('Redigeren: zoeken en markeren', () => {
  it('zoekt pas als er een term of patroon is', async () => {
    await setup();
    expect(button(s.find).disabled).toBe(true);
    fireEvent.input(terms(), { target: { value: '  ' } });
    expect(button(s.find).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(s.email));
    expect(button(s.find).disabled).toBe(false);
  });

  it('toont treffers als oranje vakken en in een lijst, zonder er al vakken van te maken', async () => {
    await setup();
    await search('geheim');
    expect(await screen.findByText('2 treffers op 2 pagina’s.')).toBeTruthy();
    expect(candidates()).toHaveLength(2);
    expect(shapes()).toHaveLength(0);
    // Alles staat standaard aangevinkt.
    const list = screen.getByRole('list', { name: s.list });
    const boxes = list.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect([...boxes].map((box) => box.checked)).toEqual([true, true]);
    expect(button(/Zet vakken \(2\)/)).toBeTruthy();
    // De omgeving van de treffer staat erbij.
    expect(list.textContent).toContain('Het geheim is hier');
    expect(screen.getByText(s.check)).toBeTruthy();
  });

  it('maakt alleen van de aangevinkte treffers vakken, in één stap ongedaan te maken', async () => {
    await setup();
    await search('geheim');
    await screen.findByText('2 treffers op 2 pagina’s.');
    fireEvent.click(screen.getByRole('checkbox', { name: /Treffer 2, pagina 2/ }));
    expect(candidates()[1]!.classList.contains('annotate-candidate--off')).toBe(true);
    expect(button(/Zet vakken \(1\)/)).toBeTruthy();

    fireEvent.click(button(/Zet vakken \(1\)/));
    expect(shapes()).toHaveLength(1);
    expect(candidates()).toHaveLength(0);
    expect(screen.getByText(s.appliedOne)).toBeTruthy();
    expect(screen.getByText(new RegExp(`^${nl.redact.countOne}`))).toBeTruthy();

    fireEvent.click(button(nl.pages.undo));
    expect(shapes()).toHaveLength(0);
  });

  it('zet met "Niets aanvinken" niets en met "Alles aanvinken" alles aan', async () => {
    await setup();
    await search('geheim');
    await screen.findByText('2 treffers op 2 pagina’s.');
    fireEvent.click(button(s.checkNone));
    expect((button(/Zet vakken \(0\)/) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button(s.checkAll));
    expect(button(/Zet vakken \(2\)/).disabled).toBe(false);
  });

  it('vindt patronen, zoals een e-mailadres', async () => {
    await setup();
    fireEvent.click(screen.getByLabelText(s.email));
    fireEvent.click(button(s.find));
    expect(await screen.findByText('1 treffer op 1 pagina.')).toBeTruthy();
    expect(screen.getByRole('list', { name: s.list }).textContent).toContain('jan@voorbeeld.nl');
  });

  it('vindt een BSN en een geboortedatum, maar niet een gewoon nummer of de briefdatum', async () => {
    fake.texts[2] = textOf(
      LONG,
      'Den Haag, 1 april 2024',
      'BSN 123456782, nr 123456789',
      'Geboren op 3 mei 1990',
    );
    await setup();
    for (const label of [s.bsn, s.birthdate, s.document, s.plate]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    fireEvent.click(screen.getByLabelText(s.bsn));
    fireEvent.click(screen.getByLabelText(s.birthdate));
    fireEvent.click(button(s.find));
    expect(await screen.findByText('2 treffers op 1 pagina.')).toBeTruthy();
    const list = screen.getByRole('list', { name: s.list });
    expect([...list.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual([
      '123456782',
      '3 mei 1990',
    ]);
  });

  it('per soort: een vinkje voor de hele soort, met het aantal plekken en waarden', async () => {
    await setup();
    fireEvent.click(screen.getByLabelText(s.email));
    await search('geheim');
    await screen.findByText('3 treffers op 2 pagina’s.');
    const kinds = screen.getByRole('group', { name: s.byKind });
    const terms = within(kinds).getByRole('checkbox', {
      name: `${s.kinds.term} 2 plekken, steeds dezelfde`,
    }) as HTMLInputElement;
    const mails = within(kinds).getByRole('checkbox', {
      name: `${s.kinds.email} 1 plek`,
    }) as HTMLInputElement;
    expect([terms.checked, mails.checked]).toEqual([true, true]);
    // Eén waarde per soort: dan is er niets uit te klappen.
    expect(kinds.querySelector('details')).toBeNull();

    // De zoektermen uit: in de lijst en op de pagina's gaan ze mee uit; alleen het adres blijft.
    fireEvent.click(terms);
    expect(terms.checked).toBe(false);
    expect(listChecks()).toEqual([false, true, false]);
    expect(candidates()[0]!.classList.contains('annotate-candidate--off')).toBe(true);
    expect(button(/Zet vakken \(1\)/)).toBeTruthy();
  });

  it('half aangevinkt als een deel aan staat; een klik zet dan alles aan', async () => {
    await setup();
    await search('geheim');
    await screen.findByText('2 treffers op 2 pagina’s.');
    const terms = screen.getByRole('checkbox', {
      name: new RegExp(`^${s.kinds.term}`),
    }) as HTMLInputElement;
    fireEvent.click(screen.getByRole('checkbox', { name: /Treffer 2, pagina 2/ }));
    expect(terms.indeterminate).toBe(true);
    expect(terms.checked).toBe(false);
    fireEvent.click(terms);
    expect(terms.indeterminate).toBe(false);
    expect(terms.checked).toBe(true);
    expect(listChecks()).toEqual([true, true]);
  });

  it('per waarde: één nummer op alle plekken uit, ook in een andere schrijfwijze', async () => {
    fake.texts[2] = textOf(LONG, 'BSN 123456782 en 111222333', 'Nog eens: 123 456 782');
    await setup();
    fireEvent.click(screen.getByLabelText(s.bsn));
    fireEvent.click(button(s.find));
    await screen.findByText('3 treffers op 1 pagina.');
    const kind = screen.getByRole('checkbox', {
      name: `${s.kinds.bsn} 3 plekken, 2 verschillende`,
    }) as HTMLInputElement;
    const details = document.querySelector<HTMLDetailsElement>('.search__values')!;
    expect(details.open).toBe(false);
    expect(within(details).getByText(s.values)).toBeTruthy();
    const often = within(details).getByRole('checkbox', { name: '123456782 ×2' });
    within(details).getByRole('checkbox', { name: '111222333 ×1' });

    fireEvent.click(often);
    expect(listChecks()).toEqual([false, true, false]);
    expect(kind.indeterminate).toBe(true);
    expect(button(/Zet vakken \(1\)/)).toBeTruthy();
    // En weer aan.
    fireEvent.click(often);
    expect(listChecks()).toEqual([true, true, true]);
    expect(kind.checked).toBe(true);
  });

  it('zegt dat treffers nog geen vakken zijn, tot je Zet vakken kiest', async () => {
    await setup();
    const status = () => document.querySelector('.tools-status p')!.textContent;
    await search('geheim');
    await screen.findByText('2 treffers op 2 pagina’s.');
    expect(status()).toContain(nl.redact.none);
    expect(status()).toContain(format(s.waitingOther, { n: 2 }));
    // De knop staat boven de lange lijst, direct onder Per soort.
    const apply = button(/Zet vakken \(2\)/);
    const list = screen.getByRole('list', { name: s.list });
    const kinds = screen.getByRole('group', { name: s.byKind });
    expect(kinds.compareDocumentPosition(apply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(apply.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Met Voorbeeld aan: een melding dat de oranje treffers nog niet zwart worden.
    fireEvent.click(screen.getByLabelText(nl.redact.preview));
    expect(screen.getByText(s.previewWaiting)).toBeTruthy();

    fireEvent.click(apply);
    expect(status()).not.toContain(format(s.waitingOther, { n: 2 }));
    expect(screen.queryByText(s.previewWaiting)).toBeNull();
  });

  it('na Treffers wissen wacht er niets meer', async () => {
    await setup();
    await search('geheim');
    await screen.findByText('2 treffers op 2 pagina’s.');
    expect(document.querySelector('.tools-status p')!.textContent).toContain(
      format(s.waitingOther, { n: 2 }),
    );
    fireEvent.click(button(s.clear));
    expect(document.querySelector('.tools-status p')!.textContent).not.toContain(
      format(s.waitingOther, { n: 2 }),
    );
  });

  it('meldt dat er niets gevonden is', async () => {
    await setup();
    await search('bestaatniet');
    expect(await screen.findByText(s.noHits)).toBeTruthy();
    expect(candidates()).toHaveLength(0);
  });

  it('slaat pagina’s zonder tekst over, tot OCR aan staat', async () => {
    fake.scans = {
      2: ocrWordsToPageText([{ text: 'geheim', x0: 20, y0: 20, x1: 120, y1: 50 }], 2, SIZE),
    };
    await setup();
    await search('geheim');
    expect(await screen.findByText(s.skippedOne)).toBeTruthy();
    expect(fake.calls).toEqual([]);
    expect(candidates()).toHaveLength(2);

    // De herkenning wordt pas geladen als je erom vraagt.
    fireEvent.click(screen.getByLabelText(s.ocr));
    expect(screen.getByText(s.ocrHelp)).toBeTruthy();
    fireEvent.click(button(s.find));
    expect(await screen.findByText('3 treffers op 3 pagina’s.')).toBeTruthy();
    expect(fake.calls).toEqual(['ocr 2']);
    expect(screen.getByText(s.recognizedOne)).toBeTruthy();
    expect(screen.getByText(s.viaOcr)).toBeTruthy();
  });

  it('laat treffers op een weggehaalde pagina verdwijnen', async () => {
    await setup();
    await search('geheim');
    await screen.findByText('2 treffers op 2 pagina’s.');
    const field = screen.getByLabelText('Pagina’s kiezen uit rapport.pdf');
    fireEvent.input(field, { target: { value: '1, 3' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(candidates()).toHaveLength(1);
    expect(screen.getByRole('list', { name: s.list }).textContent).not.toContain('jan@');
  });

  it('slaat bij opnieuw zoeken treffers over die al in een vak liggen', async () => {
    await setup();
    await search('geheim');
    await screen.findByText('2 treffers op 2 pagina’s.');
    fireEvent.click(button(/Zet vakken \(2\)/));
    expect(shapes()).toHaveLength(2);
    fireEvent.click(button(s.find));
    expect(await screen.findByText(s.noHits)).toBeTruthy();
    expect(screen.getByText('Al afgedekt door een vak en daarom niet getoond: 2.')).toBeTruthy();
    expect(shapes()).toHaveLength(2);
  });

  it('wist de treffers met één knop', async () => {
    await setup();
    await search('geheim');
    await screen.findByText('2 treffers op 2 pagina’s.');
    fireEvent.click(button(s.clear));
    expect(candidates()).toHaveLength(0);
    expect(screen.queryByRole('list', { name: s.list })).toBeNull();
  });
});
