// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { options, type VNode } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentProvider } from '../document/DocumentContext';
import { messages } from '../i18n';
import { format } from '../i18n/format';
import { LanguageProvider } from '../i18n/LanguageContext';
import type { LoadedPdf } from '../pdf/loader';
import { buildPdf, downloadPdf } from '../pdf/save';
import { penOutline } from '../annotations/pressure';
import { Workspace } from './Workspace';
import { stepEditZoom } from './AnnotateView';
import { held } from '../lib/testFiles';
import { giveAnnotatePagesWidth } from './testLayout';

giveAnnotatePagesWidth();

// Telt hoe vaak de vorm van een streep met druk wordt uitgerekend (verder werkt alles gewoon).
vi.mock('../annotations/pressure', async (importOriginal) => {
  const original = await importOriginal<typeof import('../annotations/pressure')>();
  return { ...original, penOutline: vi.fn(original.penOutline) };
});

vi.mock('../pdf/save', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../pdf/save')>()),
  buildPdf: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
  downloadPdf: vi.fn(),
}));

const nl = messages.nl;

/** Een nep-PDF; het aantal pagina's staat in de inhoud van het nepbestand ("%PDF-1.7 3"). */
function fakeLoad(bytes: Uint8Array): Promise<LoadedPdf> {
  const pageCount = Number(/%PDF-1\.7 (\d+)/.exec(new TextDecoder().decode(bytes))?.[1] ?? 1);
  const page = {
    rotate: 0,
    getViewport: ({ scale, rotation = 0 }: { scale: number; rotation?: number }) => {
      const sideways = rotation === 90 || rotation === 270;
      return {
        width: (sideways ? 842 : 595) * scale,
        height: (sideways ? 595 : 842) * scale,
      };
    },
    // Met `drawing.hold` blijft het tekenen hangen tot de test het loslaat.
    render: () => ({ promise: drawing.hold ?? Promise.resolve(), cancel: () => {} }),
    cleanup: () => {},
  };
  const pdf = { numPages: pageCount, getPage: async () => page } as unknown as PDFDocumentProxy;
  return Promise.resolve({ pdf, pageCount });
}

/** Het tekenen van de nep-PDF: zonder `hold` meteen klaar. */
const drawing: { hold: Promise<void> | null } = { hold: null };

async function setup(pages = 3, mode: 'edit' | 'redact' = 'edit') {
  const tree = (current: 'edit' | 'redact' | 'pages') => (
    <LanguageProvider initial="nl">
      <DocumentProvider load={fakeLoad} unload={() => {}}>
        <Workspace mode={current} />
      </DocumentProvider>
    </LanguageProvider>
  );
  const view = render(tree(mode));
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [new File([`%PDF-1.7 ${pages}\n`], 'rapport.pdf')] },
  });
  await screen.findByRole('list', { name: nl.edit.pages });
  // Preact voert effecten (zoals de sneltoetsen) pas na het tekenen uit. Een pagina staat pas op
  // "getekend" nadat zijn effecten gelopen hebben, en dan die van het scherm (de sneltoetsen) ook.
  // Wachten op een teken in plaats van een vaste tijd: op een drukke machine duurt het langer.
  await waitFor(() =>
    expect(document.querySelectorAll('.annotate-page[data-rendered="true"]')).toHaveLength(pages),
  );
  /** Naar de andere taak (Bewerken of Redigeren), zoals via het menu: het document blijft open. */
  const switchTo = async (next: 'edit' | 'redact') => {
    view.rerender(tree(next));
    await waitFor(() =>
      expect(document.querySelectorAll('.annotate-page[data-rendered="true"]')).toHaveLength(pages),
    );
  };
  /** Even naar Pagina's (bijvoorbeeld om een pagina te draaien); daarna terug met `switchTo`. */
  const showPages = async () => {
    view.rerender(tree('pages'));
    await screen.findAllByRole('option');
  };
  return { switchTo, showPages };
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const pageNr = (n: number) => screen.getByRole('group', { name: `Pagina ${n}` });
const shapes = () => document.querySelectorAll('[data-annotation]');
const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.body, { key, ...init });

beforeEach(() => {
  vi.mocked(buildPdf).mockClear();
  vi.mocked(downloadPdf).mockClear();
});

afterEach(() => cleanup());

describe('Bewerken: annoteren', () => {
  it('toont de pagina’s op leesbare grootte met de gereedschappen en de zoomknoppen', async () => {
    await setup(3);
    expect(screen.getAllByRole('group', { name: /^Pagina \d$/ })).toHaveLength(3);
    const toolbar = screen.getByRole('toolbar', { name: nl.edit.toolbar });
    for (const name of [
      nl.edit.select,
      nl.edit.text,
      nl.edit.highlight,
      nl.edit.rect,
      nl.edit.line,
    ]) {
      expect(within(toolbar).getByRole('button', { name })).toBeTruthy();
    }
    expect(button(nl.edit.select).getAttribute('aria-pressed')).toBe('true');
    // Geen annotaties, dus niets om ongedaan te maken.
    expect(button(nl.pages.undo).disabled).toBe(true);
    expect(screen.getByText(nl.edit.none)).toBeTruthy();
  });

  it('heeft dezelfde balk als de andere taken: bestand toevoegen en downloaden', async () => {
    await setup();
    expect(screen.getByText(nl.merge.add)).toBeTruthy();
    expect(button(nl.pages.save)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'rapport.pdf' })).toBeTruthy();
  });

  it('toont dezelfde bestandslijst als Samenvoegen, zonder de knop voor pagina’s kiezen', async () => {
    await setup(3);
    const list = screen.getByRole('list', { name: nl.merge.files });
    const item = within(list).getAllByRole('listitem')[0]!;
    expect(item.querySelector('.drag-handle')).not.toBeNull();
    expect(item.querySelector('.merge-list__name')!.textContent).toBe('rapport.pdf');
    expect(screen.getByLabelText('Pagina’s kiezen uit rapport.pdf')).toBeTruthy();
    expect(button('rapport.pdf weghalen')).toBeTruthy();
    // Rechts staan de pagina's zelf; een apart vak om pagina's te kiezen is er niet.
    expect(screen.queryByRole('button', { name: new RegExp(nl.merge.showPages) })).toBeNull();
    expect(screen.getByRole('heading', { name: nl.merge.result })).toBeTruthy();
    expect(screen.getByText('3 pagina’s', { selector: '.pane-head__meta' })).toBeTruthy();
  });

  it('volgt het bereik van een bestand: weggehaalde pagina’s verdwijnen uit de weergave', async () => {
    await setup(3);
    const field = screen.getByLabelText('Pagina’s kiezen uit rapport.pdf');
    fireEvent.input(field, { target: { value: '1, 3' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getAllByRole('group', { name: /^Pagina \d$/ })).toHaveLength(2);
    fireEvent.click(button(nl.pages.undo));
    expect(screen.getAllByRole('group', { name: /^Pagina \d$/ })).toHaveLength(3);
  });

  it('heeft één ongedaan-maken-reeks voor bestanden, pagina’s en annotaties', async () => {
    await setup(3);
    press('r');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const field = screen.getByLabelText('Pagina’s kiezen uit rapport.pdf');
    fireEvent.input(field, { target: { value: '1-2' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getAllByRole('group', { name: /^Pagina \d$/ })).toHaveLength(2);
    expect(shapes()).toHaveLength(1);

    // Eerst de laatste stap (het bereik), dan de annotatie: dezelfde knop en Ctrl+Z.
    fireEvent.click(button(nl.pages.undo));
    expect(screen.getAllByRole('group', { name: /^Pagina \d$/ })).toHaveLength(3);
    expect(shapes()).toHaveLength(1);
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(shapes()).toHaveLength(0);
    // En weer vooruit, in dezelfde volgorde.
    fireEvent.click(button(nl.pages.redo));
    expect(shapes()).toHaveLength(1);
    fireEvent.click(button(nl.pages.redo));
    expect(screen.getAllByRole('group', { name: /^Pagina \d$/ })).toHaveLength(2);
  });

  it('smelt pijltjes niet samen met een andere stap ertussen', async () => {
    await setup(2);
    press('r');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const shape = () => shapes()[0]!;
    const x = () => Number(shape().querySelector('rect')!.getAttribute('x'));
    const start = x();
    fireEvent.keyDown(shape(), { key: 'ArrowRight' });
    // Een andere stap vlak ertussen (het bereik wijzigen), daarna weer een pijltje.
    const field = screen.getByLabelText('Pagina’s kiezen uit rapport.pdf');
    fireEvent.input(field, { target: { value: '1' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.keyDown(shape(), { key: 'ArrowRight' });
    expect(x()).toBeCloseTo(start + 2, 5);
    fireEvent.click(button(nl.pages.undo));
    expect(x()).toBeCloseTo(start + 1, 5);
    fireEvent.click(button(nl.pages.undo));
    expect(screen.getAllByRole('group', { name: /^Pagina \d$/ })).toHaveLength(2);
    fireEvent.click(button(nl.pages.undo));
    expect(x()).toBeCloseTo(start, 5);
  });

  it('kiest gereedschap met sneltoetsen, en Escape gaat terug naar selecteren', async () => {
    await setup();
    for (const [key, name] of [
      ['t', nl.edit.text],
      ['h', nl.edit.highlight],
      ['r', nl.edit.rect],
      ['l', nl.edit.line],
      ['p', nl.edit.pen],
      ['m', nl.edit.marker],
    ] as const) {
      press(key);
      expect(button(name).getAttribute('aria-pressed'), name).toBe('true');
      expect(button(nl.edit.select).getAttribute('aria-pressed')).toBe('false');
    }
    press('Escape');
    expect(button(nl.edit.select).getAttribute('aria-pressed')).toBe('true');
  });

  it('plaatst met Enter een vak op de pagina, en kan dat ongedaan maken en opnieuw doen', async () => {
    await setup();
    press('r');
    fireEvent.keyDown(pageNr(2), { key: 'Enter' });
    expect(shapes()).toHaveLength(1);
    expect(within(pageNr(2)).getByRole('button', { name: nl.edit.rectOf })).toBeTruthy();
    expect(screen.getByText(/1 annotatie/)).toBeTruthy();
    expect(screen.getByText(/Gewijzigd, nog niet gedownload/)).toBeTruthy();

    fireEvent.click(button(nl.pages.undo));
    expect(shapes()).toHaveLength(0);
    expect(button(nl.pages.undo).disabled).toBe(true);
    fireEvent.click(button(nl.pages.redo));
    expect(shapes()).toHaveLength(1);
    // En met Ctrl+Z.
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(shapes()).toHaveLength(0);
  });

  it('plaatst zonder gereedschap niets', async () => {
    await setup();
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    expect(shapes()).toHaveLength(0);
  });

  it('plaatst een markering en een lijn, en telt ze', async () => {
    await setup();
    press('h');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    press('l');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    expect(shapes()).toHaveLength(2);
    expect(screen.getByText(/2 annotaties/)).toBeTruthy();
    // De annotaties staan op de pagina; "Lijn" is ook de naam van het gereedschap.
    expect(within(pageNr(1)).getByRole('button', { name: nl.edit.highlightOf })).toBeTruthy();
    expect(within(pageNr(1)).getByRole('button', { name: nl.edit.lineOf })).toBeTruthy();
  });

  it('kleur, dikte en lettergrootte volgen het gereedschap en wat geselecteerd is', async () => {
    await setup();
    // Zonder gereedschap of selectie: alleen een aanwijzing.
    expect(screen.getByText(nl.edit.optionsHint)).toBeTruthy();
    expect(screen.queryByLabelText(nl.edit.strokeWidth)).toBeNull();

    press('r');
    expect(button(nl.edit.colors.red).getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const rect = () => shapes()[0]!.querySelector('rect')!;
    fireEvent.click(button(nl.edit.colors.blue));
    expect(rect().getAttribute('stroke')).toBe('#2c56c9');
    const thin = Number(rect().getAttribute('stroke-width'));
    fireEvent.change(screen.getByLabelText(nl.edit.strokeWidth), { target: { value: '6' } });
    // 6 punten is drie keer zo dik als de standaard van 2.
    expect(Number(rect().getAttribute('stroke-width')) / thin).toBeCloseTo(3, 5);

    // Kleur en dikte zijn twee stappen om ongedaan te maken.
    fireEvent.click(button(nl.pages.undo));
    expect(Number(rect().getAttribute('stroke-width'))).toBeCloseTo(thin, 5);
    expect(rect().getAttribute('stroke')).toBe('#2c56c9');
    fireEvent.click(button(nl.pages.undo));
    expect(rect().getAttribute('stroke')).toBe('#d92d20');

    // Tekst heeft een lettergrootte maar geen dikte.
    press('Escape');
    press('t');
    expect(screen.getByLabelText(nl.edit.textSize)).toBeTruthy();
    expect(screen.queryByLabelText(nl.edit.strokeWidth)).toBeNull();
    // Een markering heeft alleen een kleur.
    press('h');
    expect(screen.queryByLabelText(nl.edit.textSize)).toBeNull();
    expect(screen.queryByLabelText(nl.edit.strokeWidth)).toBeNull();
    expect(button(nl.edit.colors.yellow).getAttribute('aria-pressed')).toBe('true');
  });

  it('verwijdert een geselecteerde annotatie met Delete en met de knop', async () => {
    await setup();
    press('r');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    expect(shapes()).toHaveLength(1);
    // Net geplaatst is geselecteerd: de knop is er.
    fireEvent.click(button(nl.edit.remove));
    expect(shapes()).toHaveLength(0);

    fireEvent.click(button(nl.pages.undo));
    const shape = shapes()[0]!;
    fireEvent.focus(shape);
    fireEvent.keyDown(shape, { key: 'Delete' });
    expect(shapes()).toHaveLength(0);
  });

  it('schuift een annotatie met de pijltjes, en alle pijltjes achter elkaar zijn één stap', async () => {
    await setup();
    press('r');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const shape = () => shapes()[0]!;
    const x = () => Number(shape().querySelector('rect')!.getAttribute('x'));
    const start = x();
    fireEvent.keyDown(shape(), { key: 'ArrowRight' });
    fireEvent.keyDown(shape(), { key: 'ArrowRight', shiftKey: true });
    // Een stap van 1 punt en een van 10 punten (op een pagina zonder zoom is een punt een beeldpunt).
    expect(x()).toBeCloseTo(start + 11, 5);
    fireEvent.click(button(nl.pages.undo));
    expect(x()).toBeCloseTo(start, 5);
  });

  it('typt tekst, meldt tekens die niet kunnen en legt hem vast met Escape', async () => {
    await setup();
    press('t');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const field = screen.getByRole('textbox', { name: nl.edit.textLabel }) as HTMLTextAreaElement;
    fireEvent.input(field, { target: { value: 'Hallo α' } });
    // De zoomwaarde is ook een status (output); de melding staat in de andere.
    const statuses = screen
      .getAllByRole('status')
      .map((status) => status.textContent)
      .join(' ');
    expect(statuses).toContain('α');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: nl.edit.textLabel })).toBeNull();
    expect(within(pageNr(1)).getByRole('button', { name: 'Tekst: Hallo α' })).toBeTruthy();
    expect(screen.getByText(/1 annotatie/)).toBeTruthy();
  });

  it('gooit een lege tekst weg en laat geen spoor in ongedaan maken', async () => {
    await setup();
    press('t');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('textbox', { name: nl.edit.textLabel }), { key: 'Escape' });
    expect(shapes()).toHaveLength(0);
    expect(button(nl.pages.undo).disabled).toBe(true);
  });

  it('zoomt in vaste stappen van de echte maat, en terug naar passend', async () => {
    await setup();
    const width = () => Number(pageNr(1).style.width.replace('px', ''));
    const label = () => document.querySelector('.zoom-bar__value')!.textContent;
    // Het vak is 595 breed: een A4 (595 punten, 793 bij 100%) staat passend op 75%.
    const fit = width();
    expect(fit).toBe(595);
    expect(label()).toBe('75%');
    fireEvent.click(button(nl.pageBar.zoomIn));
    expect(label()).toBe('100%');
    expect(width()).toBeCloseTo((595 * 96) / 72, 3);
    expect(button(nl.pageBar.fitWidth).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button(nl.pageBar.zoomIn));
    expect(label()).toBe('125%');
    expect(width()).toBeCloseTo((595 * 96 * 1.25) / 72, 3);
    // Kleiner: 100%, en dan passend (75% ligt niet boven passend).
    fireEvent.click(button(nl.pageBar.zoomOut));
    expect(label()).toBe('100%');
    fireEvent.click(button(nl.pageBar.zoomOut));
    expect(width()).toBe(fit);
    expect(label()).toBe('75%');
    expect(button(nl.pageBar.fitWidth).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button(nl.pageBar.zoomIn));
    fireEvent.click(button(nl.pageBar.fitWidth));
    expect(width()).toBe(fit);
  });

  it('het percentage hangt aan de eerste pagina zoals je hem ziet, ook gedraaid', async () => {
    const { switchTo, showPages } = await setup(1);
    // Een kwartslag gedraaid is de pagina 842 punten breed: passend (595) is dan 53%.
    await showPages();
    fireEvent.click(screen.getAllByRole('option')[0]!);
    fireEvent.click(button(nl.pages.rotateRight));
    await switchTo('edit');
    await waitFor(() =>
      expect(document.querySelector('.zoom-bar__value')!.textContent).toBe('53%'),
    );
  });

  it('toont bij uitzoomen meer pagina’s naast elkaar, als overzicht', async () => {
    await setup(4);
    const label = () => document.querySelector('.zoom-bar__value')!.textContent;
    const width = () => Number(pageNr(1).style.width.replace('px', ''));
    expect(label()).toBe('75%');
    // 2, 3 en 4 naast elkaar (met 20 ertussen); het percentage is dat van de echte maat.
    for (const [expected, columns] of [
      ['36%', 2],
      ['23%', 3],
      ['17%', 4],
    ] as const) {
      fireEvent.click(button(nl.pageBar.zoomOut));
      expect(label()).toBe(expected);
      expect(width()).toBeCloseTo((595 - (columns - 1) * 20) / columns, 3);
    }
    expect(button(nl.pageBar.zoomOut).disabled).toBe(true);
    // Groter vanuit het overzicht: weer minder naast elkaar, dan passend.
    fireEvent.click(button(nl.pageBar.zoomIn));
    expect(label()).toBe('23%');
    fireEvent.click(button(nl.pageBar.fitWidth));
    expect(label()).toBe('75%');
  });

  it('weggaan tijdens het opslaan: er komt geen download meer', async () => {
    const { switchTo } = await setup(2);
    press('r');
    fireEvent.keyDown(pageNr(2), { key: 'Enter' });
    const work = held(new Uint8Array([37, 80, 68, 70]));
    vi.mocked(buildPdf).mockImplementationOnce(() => work.promise);
    fireEvent.click(button(nl.pages.save));
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));
    await waitFor(() => expect(buildPdf).toHaveBeenCalledTimes(1));
    // Naar Redigeren (een ander scherm), terwijl het opslaan nog loopt.
    await switchTo('redact');
    await waitFor(() => expect(vi.mocked(buildPdf).mock.calls[0]![2]!.signal!.aborted).toBe(true));
    work.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(downloadPdf).not.toHaveBeenCalled();
  });

  it('wat je tijdens het opslaan nog verandert, blijft "gewijzigd"', async () => {
    await setup(2);
    press('r');
    fireEvent.keyDown(pageNr(2), { key: 'Enter' });
    const work = held(new Uint8Array([37, 80, 68, 70]));
    vi.mocked(buildPdf).mockImplementationOnce(() => work.promise);
    fireEvent.click(button(nl.pages.save));
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));
    await waitFor(() => expect(buildPdf).toHaveBeenCalledTimes(1));
    // Nog een vak, terwijl het opslaan loopt: dat zit niet in de download.
    press('r');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    work.release();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Gewijzigd, nog niet gedownload/)).toBeTruthy();
  });

  it('downloadt met de annotaties en telt daarna als bewaard', async () => {
    await setup(2);
    press('r');
    fireEvent.keyDown(pageNr(2), { key: 'Enter' });
    fireEvent.click(button(nl.pages.save));
    expect((screen.getByLabelText(nl.saveDialog.label) as HTMLInputElement).value).toBe(
      'rapport (bewerkt)',
    );
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));

    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    const options = vi.mocked(buildPdf).mock.calls[0]![2]!;
    expect(options.annotations).toHaveLength(1);
    expect(options.annotations![0]).toMatchObject({ kind: 'rect' });
    expect(vi.mocked(downloadPdf).mock.calls[0]![1]).toBe('rapport (bewerkt).pdf');
    await screen.findByText('Opgeslagen als rapport (bewerkt).pdf.');
    expect(screen.queryByText(/Gewijzigd, nog niet gedownload/)).toBeNull();
  });

  it('sluit het document en begint met een lege lijst annotaties', async () => {
    await setup();
    press('r');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    expect(shapes()).toHaveLength(1);
    // Het vak is nog niet gedownload: eerst bevestigen.
    fireEvent.click(screen.getByRole('button', { name: nl.document.close }));
    fireEvent.click(screen.getByRole('button', { name: nl.closeDialog.confirm }));
    // Terug bij het keuzevak; een nieuw document begint zonder annotaties.
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File([`%PDF-1.7 2\n`], 'nieuw.pdf')] },
    });
    await screen.findByRole('list', { name: nl.edit.pages });
    expect(shapes()).toHaveLength(0);
    expect(button(nl.pages.undo).disabled).toBe(true);
  });
});

describe('Bewerken: veel pagina’s', () => {
  /** Telt hoe vaak een onderdeel echt tekent, via de haak van Preact vóór het tekenen. */
  function countRenders(name: string) {
    const internal = options as unknown as { __r?: (vnode: VNode) => void };
    const before = internal.__r;
    let count = 0;
    internal.__r = (vnode) => {
      before?.(vnode);
      if (typeof vnode.type === 'function' && vnode.type.name === name) count += 1;
    };
    return {
      get count() {
        return count;
      },
      reset: () => {
        count = 0;
      },
      stop: () => {
        internal.__r = before;
      },
    };
  }

  it('tekent bij het slepen van een vak alleen de pagina met dat vak opnieuw', async () => {
    const PAGES = 40;
    const MOVES = 10;
    const renders = countRenders('AnnotatePage');
    try {
      await setup(PAGES);
      // Zonder dit teken is de telling waardeloos: elke pagina heeft minstens één keer getekend.
      expect(renders.count).toBeGreaterThanOrEqual(PAGES);

      // Een paar vakken op andere pagina's, zodat er ook iets te filteren valt.
      press('r');
      for (const n of [5, 10, 15]) fireEvent.keyDown(pageNr(n), { key: 'Enter' });
      expect(shapes()).toHaveLength(3);

      const overlay = pageNr(1).querySelector('svg')!;
      fireEvent.pointerDown(overlay, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
      renders.reset();
      for (let i = 1; i <= MOVES; i += 1) {
        fireEvent.pointerMove(overlay, {
          pointerId: 1,
          clientX: 100 + i * 5,
          clientY: 100 + i * 3,
        });
      }
      // Het vak groeit op pagina 1 mee (er wordt dus echt getekend), maar de andere 39 blijven staan.
      expect(renders.count).toBeGreaterThan(0);
      expect(renders.count).toBeLessThanOrEqual(MOVES);
      fireEvent.pointerUp(overlay, { pointerId: 1 });
      expect(shapes()).toHaveLength(4);
    } finally {
      renders.stop();
    }
  });
});

describe('Redigeren: het verslag na het downloaden', () => {
  it('meldt pagina’s zonder vak die voor de veiligheid ook een afbeelding zijn geworden', async () => {
    vi.mocked(buildPdf).mockImplementationOnce(async (_sources, _pages, options) => {
      options?.redaction?.onDone?.({ pages: [0, 1], recognized: [], reduced: false, extra: [0] });
      return new Uint8Array([37, 80, 68, 70]);
    });
    await setup(2, 'redact');
    press('r');
    fireEvent.keyDown(pageNr(2), { key: 'Enter' });
    fireEvent.click(button(nl.pages.save));
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));
    const status = await screen.findByText(/Opgeslagen als/);
    expect(status.textContent).toContain(nl.redact.extraOne);
  });
});

describe('Bewerken: tekst typen direct na het klikken', () => {
  it('het tekstvak heeft de focus zodra het er staat, zodat de eerste letter niet wegvalt', async () => {
    await setup(1);
    press('t');
    const overlay = pageNr(1).querySelector('svg')!;
    // Zonder act: zoals in de browser, waar effecten na het tekenen pas later kunnen lopen.
    overlay.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
    );
    // Preact tekent in een microtaak; daarna moet het tekstvak meteen de focus hebben.
    await new Promise((resolve) => queueMicrotask(() => resolve(null)));
    await new Promise((resolve) => queueMicrotask(() => resolve(null)));
    const field = screen.getByRole('textbox', { name: nl.edit.textLabel });
    expect(document.activeElement).toBe(field);
  });
});

describe('Bewerken en Redigeren: elk een eigen scherm', () => {
  const pressed = (name: string) => button(name).getAttribute('aria-pressed');

  it('van Bewerken (Markeren gekozen) naar Redigeren: daar staat Selecteren, geen markeerstift', async () => {
    const { switchTo } = await setup(2, 'edit');
    fireEvent.click(button(nl.edit.highlight));
    expect(pressed(nl.edit.highlight)).toBe('true');
    await switchTo('redact');
    expect(pressed(nl.redact.select)).toBe('true');
    expect(pressed(nl.redact.redact)).toBe('false');
    // Enter op een pagina met Redactievak gekozen zet een redactievak, geen markering.
    fireEvent.click(button(nl.redact.redact));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    expect(within(pageNr(1)).getByRole('button', { name: nl.redact.boxOf })).toBeTruthy();
  });

  it('van Redigeren naar Bewerken: Selecteren, en de vakken blijven bewaard', async () => {
    const { switchTo } = await setup(2, 'redact');
    fireEvent.click(button(nl.redact.redact));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    expect(shapes()).toHaveLength(1);
    await switchTo('edit');
    expect(pressed(nl.edit.select)).toBe('true');
    expect(shapes()).toHaveLength(1);
    // Terug: het vak staat er nog, en het gereedschap begint weer bij Selecteren.
    await switchTo('redact');
    expect(shapes()).toHaveLength(1);
    expect(pressed(nl.redact.select)).toBe('true');
  });
});

describe('Bewerken en Redigeren: slepen, ook met een vinger', () => {
  // In jsdom staat elke pagina op (0, 0): een punt op het scherm is dan een punt op de pagina in
  // beeldpunten, en vakken en greepjes staan in dezelfde maat.
  const overlay = (n = 1) => pageNr(n).querySelector('svg')!;
  const rectOf = (i = 0) => {
    const rect = shapes()[i]!.querySelector('rect')!;
    return ['x', 'y', 'width', 'height'].map((key) => Number(rect.getAttribute(key)));
  };
  const handle = (name: string) =>
    document.querySelector<SVGRectElement>(`[data-handle="${name}"]`)!;
  /** Het midden van een greepje (een vierkantje). */
  const at = (element: Element) => {
    const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((key) =>
      Number(element.getAttribute(key)),
    );
    return [x! + width! / 2, y! + height! / 2];
  };
  /** Een vinger (of muis) neerzetten, bewegen en optillen. */
  function slide(target: Element, from: number[], to: number[], pointerType = 'touch') {
    const init = { button: 0, pointerId: 7, pointerType };
    fireEvent.pointerDown(target, { ...init, clientX: from[0], clientY: from[1] });
    fireEvent.pointerMove(overlay(), { ...init, clientX: to[0], clientY: to[1] });
    fireEvent.pointerUp(overlay(), { ...init, clientX: to[0], clientY: to[1] });
  }

  it('Redigeren: met een vinger een vak tekenen', async () => {
    await setup(1, 'redact');
    fireEvent.click(button(nl.redact.redact));
    slide(overlay(), [100, 100], [250, 180]);
    expect(shapes()).toHaveLength(1);
    expect(rectOf()).toEqual([100, 100, 150, 80]);
  });

  it('een afgebroken aanraking (de browser gaat scrollen) laat geen half vak achter', async () => {
    await setup(1, 'redact');
    fireEvent.click(button(nl.redact.redact));
    const init = { button: 0, pointerId: 7, pointerType: 'touch' };
    fireEvent.pointerDown(overlay(), { ...init, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(overlay(), { ...init, clientX: 160, clientY: 150 });
    expect(shapes()).toHaveLength(1); // het concept, tijdens het slepen
    fireEvent.pointerCancel(overlay(), init);
    expect(shapes()).toHaveLength(0);
    fireEvent.pointerUp(overlay(), { ...init, clientX: 200, clientY: 200 });
    expect(shapes()).toHaveLength(0);
  });

  it('een greepje verslepen maakt het vak groter; het vak verslepen schuift het', async () => {
    await setup(1, 'redact');
    fireEvent.click(button(nl.redact.redact));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const [x, y, width, height] = rectOf();
    // Rechtsonder 40 naar rechts en 30 omlaag.
    slide(handle('se'), at(handle('se')), [at(handle('se'))[0]! + 40, at(handle('se'))[1]! + 30]);
    expect(rectOf()).toEqual([x, y, width! + 40, height! + 30]);
    // Linksboven 10 naar links: het vak groeit naar links.
    slide(handle('nw'), at(handle('nw')), [at(handle('nw'))[0]! - 10, at(handle('nw'))[1]!]);
    expect(rectOf()).toEqual([x! - 10, y, width! + 50, height! + 30]);

    // Bij Selecteren het hele vak verslepen.
    fireEvent.click(button(nl.redact.select));
    const box = shapes()[0]!.querySelector('rect')!;
    slide(box, [x! + 20, y! + 10], [x! + 45, y! + 30]);
    expect(rectOf()).toEqual([x! + 15, y! + 20, width! + 50, height! + 30]);
  });

  it('een gekozen vak heeft acht vierkante greepjes, zoals de leesvakken van Platte tekst', async () => {
    await setup(1, 'edit');
    fireEvent.click(button(nl.edit.rect));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const grips = [...document.querySelectorAll('[data-handle]')];
    expect(grips.map((grip) => grip.getAttribute('data-handle'))).toEqual([
      'nw',
      'n',
      'ne',
      'e',
      'se',
      's',
      'sw',
      'w',
    ]);
    for (const grip of grips) {
      expect(grip.tagName.toLowerCase()).toBe('rect');
      // De gedeelde vormgeving en de pijl in de richting van het greepje.
      expect(grip.classList.contains('handle')).toBe(true);
      expect(grip.classList.contains(`handle--${grip.getAttribute('data-handle')}`)).toBe(true);
    }
    // Op de hoeken en midden op de zijden van het vak.
    const [x, y, width, height] = rectOf();
    expect(at(handle('nw'))).toEqual([x, y]);
    expect(at(handle('n'))).toEqual([x! + width! / 2, y]);
    expect(at(handle('e'))).toEqual([x! + width!, y! + height! / 2]);
    expect(at(handle('se'))).toEqual([x! + width!, y! + height!]);
    expect(at(handle('sw'))).toEqual([x, y! + height!]);
  });

  it('een zijgreepje verandert alleen die kant van het vak', async () => {
    await setup(1, 'redact');
    fireEvent.click(button(nl.redact.redact));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const [x, y, width, height] = rectOf();
    slide(handle('e'), at(handle('e')), [at(handle('e'))[0]! + 30, at(handle('e'))[1]! + 25]);
    expect(rectOf()).toEqual([x, y, width! + 30, height]);
    slide(handle('n'), at(handle('n')), [at(handle('n'))[0]! - 15, at(handle('n'))[1]! - 20]);
    expect(rectOf()).toEqual([x, y! - 20, width! + 30, height! + 20]);
    slide(handle('w'), at(handle('w')), [at(handle('w'))[0]! + 10, at(handle('w'))[1]! + 40]);
    expect(rectOf()).toEqual([x! + 10, y! - 20, width! + 20, height! + 20]);
    slide(handle('s'), at(handle('s')), [at(handle('s'))[0]! + 50, at(handle('s'))[1]! + 5]);
    expect(rectOf()).toEqual([x! + 10, y! - 20, width! + 20, height! + 25]);
  });

  it('op een gedraaide pagina volgt een zijgreepje wat je ziet', async () => {
    const { switchTo, showPages } = await setup(1, 'redact');
    // In Pagina's een kwartslag rechtsom draaien, dan terug naar Redigeren.
    await showPages();
    fireEvent.click(screen.getAllByRole('option')[0]!);
    fireEvent.click(button(nl.pages.rotateRight));
    await switchTo('redact');
    fireEvent.click(button(nl.redact.redact));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const [x, y, width, height] = rectOf();
    // Liggend in beeld: het vak van het toetsenbord staat nu rechtop.
    expect(height!).toBeGreaterThan(width!);
    // De rechterkant op het scherm 30 naar rechts: alleen breder, zoals je het ziet.
    slide(handle('e'), at(handle('e')), [at(handle('e'))[0]! + 30, at(handle('e'))[1]! + 20]);
    const [x2, y2, width2, height2] = rectOf();
    expect(x2).toBeCloseTo(x!, 5);
    expect(y2).toBeCloseTo(y!, 5);
    expect(width2).toBeCloseTo(width! + 30, 5);
    expect(height2).toBeCloseTo(height!, 5);
  });

  it('een lijn heeft twee vierkante greepjes, op de uiteinden', async () => {
    await setup(1, 'edit');
    fireEvent.click(button(nl.edit.line));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const grips = [...document.querySelectorAll('[data-handle]')];
    expect(grips.map((grip) => grip.getAttribute('data-handle'))).toEqual(['p1', 'p2']);
    const line = shapes()[0]!.querySelectorAll('line')[1]!;
    const end = (n: 1 | 2) => [
      Number(line.getAttribute(`x${n}`)),
      Number(line.getAttribute(`y${n}`)),
    ];
    expect(at(handle('p1'))).toEqual(end(1));
    expect(at(handle('p2'))).toEqual(end(2));
    for (const grip of grips) {
      expect(grip.tagName.toLowerCase()).toBe('rect');
      expect(grip.classList.contains('handle')).toBe(true);
      expect(grip.classList.contains('handle--end')).toBe(true);
    }
  });

  it('een beweging van minder dan 3 beeldpunten verplaatst een vak niet', async () => {
    await setup(1, 'redact');
    fireEvent.click(button(nl.redact.redact));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    fireEvent.click(button(nl.redact.select));
    const before = rectOf();
    const box = shapes()[0]!.querySelector('rect')!;
    slide(box, [before[0]! + 5, before[1]! + 5], [before[0]! + 6, before[1]! + 7]);
    expect(rectOf()).toEqual(before);
    // Een echte beweging wel, ook met de muis.
    slide(box, [before[0]! + 5, before[1]! + 5], [before[0]! + 25, before[1]! + 5], 'mouse');
    expect(rectOf()[0]).toBe(before[0]! + 20);
  });

  it('een vinger op een greepje of een vak houdt het scrollen tegen; ernaast niet', async () => {
    await setup(1, 'redact');
    fireEvent.click(button(nl.redact.redact));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    fireEvent.click(button(nl.redact.select));
    // fireEvent geeft false als de app het standaardgedrag (hier: scrollen) heeft tegengehouden.
    expect(fireEvent.touchStart(handle('se'))).toBe(false);
    expect(fireEvent.touchStart(shapes()[0]!.querySelector('rect')!)).toBe(false);
    expect(fireEvent.touchStart(overlay())).toBe(true);
  });

  it('een vak dat bij deze taak niet te pakken is, houdt het scrollen niet tegen', async () => {
    const { switchTo } = await setup(1, 'edit');
    fireEvent.click(button(nl.edit.rect));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    await switchTo('redact');
    // De rechthoek van Bewerken staat in Redigeren alleen in beeld (data-inert).
    const inert = document.querySelector('[data-inert] rect')!;
    expect(fireEvent.touchStart(inert)).toBe(true);
  });
});

describe('Bewerken en Redigeren: meer vingers tegelijk', () => {
  const overlay = (n = 1) => pageNr(n).querySelector('svg')!;
  /** Een vinger met zijn eigen nummer, zoals de browser ze uit elkaar houdt. */
  const finger = (pointerId: number, n = 1) => {
    const at = ([clientX, clientY]: number[]) => ({
      button: 0,
      pointerId,
      pointerType: 'touch',
      clientX,
      clientY,
    });
    return {
      down: (point: number[], target: Element = overlay(n)) =>
        fireEvent.pointerDown(target, at(point)),
      move: (point: number[]) => fireEvent.pointerMove(overlay(n), at(point)),
      up: (point: number[]) => fireEvent.pointerUp(overlay(n), at(point)),
      cancel: () => fireEvent.pointerCancel(overlay(n), at([0, 0])),
    };
  };
  /** Alle getallen uit een vorm: het pad van een streep, of de plek en maat van een vak of lijn. */
  const geometry = (i = 0) => {
    const shape = shapes()[i]!;
    const path = shape.querySelectorAll('path')[1];
    if (path) return path.getAttribute('d');
    const line = shape.querySelectorAll('line')[1];
    if (line) return ['x1', 'y1', 'x2', 'y2'].map((key) => line.getAttribute(key)).join(' ');
    const rect = shape.querySelector('rect')!;
    return ['x', 'y', 'width', 'height'].map((key) => rect.getAttribute(key)).join(' ');
  };
  const first = [
    [100, 100],
    [130, 160],
    [160, 110],
    [200, 180],
  ];

  for (const [key, mode] of [
    ['p', 'edit'],
    ['m', 'edit'],
    ['h', 'edit'],
    ['r', 'edit'],
    ['l', 'edit'],
    ['r', 'redact'],
  ] as const) {
    it(`alleen de eerste vinger tekent (${mode}, ${key})`, async () => {
      await setup(1, mode);
      press(key);
      // Zo hoort het: met één vinger.
      const one = finger(5);
      one.down(first[0]!);
      for (const point of first.slice(1)) one.move(point);
      one.up(first[3]!);
      const expected = geometry();
      fireEvent.click(button(nl.pages.undo));
      expect(shapes()).toHaveLength(0);

      // Dezelfde beweging, met er drie vingers doorheen die neerkomen, bewegen en optillen.
      const [two, three] = [finger(6), finger(7)];
      one.down(first[0]!);
      one.move(first[1]!);
      two.down([400, 400]);
      two.move([420, 500]);
      one.move(first[2]!);
      three.down([300, 600]);
      two.move([450, 420]);
      two.up([450, 420]);
      expect(shapes()).toHaveLength(1);
      three.move([310, 700]);
      one.move(first[3]!);
      three.cancel();
      one.up(first[3]!);
      expect(shapes()).toHaveLength(1);
      expect(geometry()).toBe(expected);
      // Eén tekening, dus één stap om ongedaan te maken.
      fireEvent.click(button(nl.pages.undo));
      expect(shapes()).toHaveLength(0);
      expect(button(nl.pages.undo).disabled).toBe(true);
    });
  }

  it('een tweede vinger stoort het verslepen en vergroten ook niet', async () => {
    await setup(1);
    press('r');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    press('v');
    const [x, y, width, height] = geometry()!.split(' ').map(Number) as [
      number,
      number,
      number,
      number,
    ];
    const [one, two] = [finger(5), finger(6)];
    // Verslepen: de tweede vinger komt naast het vak neer (dat zou het vak anders loslaten).
    one.down([x + 20, y + 10], shapes()[0]!.querySelector('rect')!);
    one.move([x + 30, y + 15]);
    two.down([20, 20]);
    two.move([60, 90]);
    two.up([60, 90]);
    one.move([x + 45, y + 30]);
    one.up([x + 45, y + 30]);
    expect(geometry()).toBe([x + 25, y + 20, width, height].join(' '));
    expect(shapes()[0]!.getAttribute('aria-pressed')).toBe('true');
    // Vergroten met het greepje rechtsonder.
    const grip = document.querySelector('[data-handle="se"]')!;
    const corner = [x + 25 + width, y + 20 + height] as const;
    one.down([...corner], grip);
    two.down([20, 20]);
    two.move([10, 10]);
    two.up([10, 10]);
    one.move([corner[0] + 40, corner[1] + 30]);
    one.up([corner[0] + 40, corner[1] + 30]);
    expect(geometry()).toBe([x + 25, y + 20, width + 40, height + 30].join(' '));
  });

  it('ook niet als hij op een andere pagina neerkomt', async () => {
    await setup(2);
    press('r');
    const [one, other] = [finger(5, 1), finger(6, 2)];
    one.down([100, 100]);
    one.move([150, 150]);
    other.down([300, 300]);
    other.move([400, 400]);
    other.up([400, 400]);
    one.move([200, 180]);
    one.up([200, 180]);
    expect(shapes()).toHaveLength(1);
    expect(pageNr(1).querySelectorAll('[data-annotation]')).toHaveLength(1);
    expect(geometry()).toBe('100 100 100 80');
  });

  it('is de eerste vinger weg, dan kan elke vinger weer tekenen', async () => {
    await setup(2);
    press('r');
    const [one, two] = [finger(5), finger(6)];
    // Optillen, afgebroken door de browser, en optillen terwijl een andere vinger blijft liggen.
    one.down([100, 100]);
    one.move([150, 150]);
    one.up([150, 150]);
    two.down([200, 200]);
    two.move([260, 250]);
    expect(shapes()).toHaveLength(2);
    two.cancel();
    expect(shapes()).toHaveLength(1);
    one.down([300, 300]);
    two.down([10, 10]);
    one.move([350, 360]);
    one.up([350, 360]);
    // De vinger die bleef liggen, begint niet alsnog.
    two.move([90, 90]);
    two.up([90, 90]);
    expect(shapes()).toHaveLength(2);
    expect(geometry(1)).toBe('300 300 50 60');
    two.down([400, 400]);
    two.move([450, 460]);
    two.up([450, 460]);
    expect(shapes()).toHaveLength(3);
    expect(geometry(2)).toBe('400 400 50 60');
  });

  it('verdwijnt de pagina onder je vinger, dan kun je op een andere verder', async () => {
    await setup(2);
    press('r');
    finger(5, 2).down([100, 100]);
    const field = screen.getByLabelText('Pagina’s kiezen uit rapport.pdf');
    fireEvent.input(field, { target: { value: '1' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Pagina 2' })).toBeNull());
    const two = finger(6, 1);
    two.down([200, 200]);
    two.move([260, 250]);
    two.up([260, 250]);
    expect(within(pageNr(1)).getAllByRole('button', { name: nl.edit.rectOf })).toHaveLength(1);
  });
});

describe('Bewerken: tekenen met een stylus', () => {
  const overlay = (n = 1) => pageNr(n).querySelector('svg')!;
  /** De zichtbare vorm van een streep (de eerste is de onzichtbare lijn om aan te wijzen). */
  const visible = (i = 0) => shapes()[i]!.querySelectorAll('path')[1]!;
  const device = (pointerId: number, pointerType: string, n = 1) => {
    const at = ([clientX, clientY, pressure = 0]: number[]) => ({
      button: 0,
      pointerId,
      pointerType,
      clientX,
      clientY,
      pressure,
    });
    return {
      down: (point: number[]) => fireEvent.pointerDown(overlay(n), at(point)),
      move: (point: number[]) => fireEvent.pointerMove(overlay(n), at(point)),
      up: (point: number[]) => fireEvent.pointerUp(overlay(n), at(point)),
      draw(points: number[][]) {
        this.down(points[0]!);
        for (const point of points.slice(1)) this.move(point);
        this.up(points.at(-1)!);
      },
    };
  };
  const stylus = device(9, 'pen');
  /** x, y en druk: van licht naar hard. */
  const pressed = [
    [100, 100, 0.2],
    [130, 160, 0.6],
    [160, 110, 0.8],
    [200, 180, 1],
  ];
  const download = async () => {
    fireEvent.click(button(nl.pages.save));
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    return vi.mocked(buildPdf).mock.calls[0]![2]!.annotations!;
  };

  it('hoe harder je drukt, hoe dikker: een gevulde vorm, met de druk erbij in de download', async () => {
    await setup(1);
    press('p');
    stylus.down(pressed[0]!);
    stylus.move(pressed[1]!);
    // Tijdens het tekenen al.
    expect(visible().getAttribute('fill')).toBe('#d92d20');
    expect(visible().getAttribute('stroke')).toBeNull();
    stylus.move(pressed[2]!);
    stylus.move(pressed[3]!);
    stylus.up(pressed[3]!);
    expect(shapes()).toHaveLength(1);
    expect(visible().getAttribute('fill')).toBe('#d92d20');
    expect(visible().getAttribute('d')!.endsWith('Z')).toBe(true);
    // Het kader past om de dikste plek: halve dikte × 1,7 gehaald uit de gladgestreken druk.
    const [stroke] = await download();
    expect(stroke).toMatchObject({ kind: 'pen', strokeWidth: 2 });
    const points = stroke!.kind === 'pen' ? stroke!.points : [];
    expect(points.map(({ x, y }) => [x, y])).toEqual(pressed.map(([x, y]) => [x, y]));
    // De eerste telt helemaal, elke volgende voor 40 %.
    [0.2, 0.36, 0.536, 0.7216].forEach((pressure, i) =>
      expect(points[i]!.pressure, `punt ${i}`).toBeCloseTo(pressure, 6),
    );
    const frame = shapes()[0]!.querySelector('.annotate-shape__outline')!;
    expect(Number(frame.getAttribute('x'))).toBeCloseTo(100 - 3 - (0.3 + 1.4 * 0.7216), 6);
  });

  it('neemt de druk van de plekken tussendoor mee, en blijft op de pagina', async () => {
    await setup(1);
    press('p');
    stylus.down([100, 100, 0.5]);
    const move = new MouseEvent('pointermove', { bubbles: true, clientX: 200, clientY: 180 });
    const between = [
      { clientX: 130, clientY: 160, pressure: 1 },
      { clientX: -40, clientY: 180, pressure: 1 },
    ];
    Object.defineProperty(move, 'getCoalescedEvents', { value: () => between });
    Object.defineProperty(move, 'pointerId', { value: 9 });
    fireEvent(overlay(), move);
    stylus.up([-40, 180, 0]);
    const [stroke] = await download();
    const points = stroke!.kind === 'pen' ? stroke!.points : [];
    expect(points.map(({ x }) => x)).toEqual([100, 130, 0]);
    expect(points[1]!.pressure).toBeCloseTo(0.7, 6);
    expect(points[2]!.pressure).toBeCloseTo(0.82, 6);
  });

  it('kleur en dikte veranderen de vorm achteraf, en inzoomen vergroot hem', async () => {
    await setup(1);
    press('p');
    stylus.draw(pressed);
    const before = visible().getAttribute('d');
    fireEvent.click(button(nl.edit.colors.blue));
    expect(visible().getAttribute('fill')).toBe('#2c56c9');
    expect(visible().getAttribute('d')).toBe(before);
    fireEvent.change(screen.getByLabelText(nl.edit.strokeWidth), { target: { value: '6' } });
    const thick = visible().getAttribute('d')!;
    expect(thick).not.toBe(before);
    // Ingezoomd: de vorm is mee vergroot, en overal aan te wijzen (ook op de dikste plek).
    for (let i = 0; i < 4; i++) fireEvent.click(button(nl.pageBar.zoomIn));
    const scale = Number(pageNr(1).style.width.replace('px', '')) / 595;
    expect(scale).toBeGreaterThan(2);
    const start = (d: string) =>
      d
        .match(/[\d.]+/g)!
        .slice(0, 2)
        .map(Number);
    expect(start(visible().getAttribute('d')!)[0]).toBeCloseTo(start(thick)[0]! * scale, 1);
    const hit = shapes()[0]!.querySelector('path')!;
    expect(Number(hit.getAttribute('stroke-width'))).toBeCloseTo(
      6 * (0.3 + 1.4 * 0.7216) * scale,
      4,
    );
    fireEvent.click(button(nl.pageBar.fitWidth));
    fireEvent.click(button(nl.pages.undo));
    expect(visible().getAttribute('d')).toBe(before);
  });

  it('muis, vinger en markeerstift houden één dikte, wat ze ook als druk melden', async () => {
    await setup(1);
    press('p');
    device(1, 'mouse').draw(pressed);
    device(2, 'touch').draw(pressed);
    press('m');
    stylus.draw(pressed);
    expect(shapes()).toHaveLength(3);
    for (const [i, width] of [2, 2, 12].entries()) {
      expect(visible(i).getAttribute('fill')).toBe('none');
      expect(visible(i).getAttribute('stroke-width')).toBe(String(width));
    }
    const strokes = await download();
    for (const stroke of strokes) {
      if (stroke.kind !== 'pen' && stroke.kind !== 'marker') throw new Error(stroke.kind);
      expect(stroke.points.every((point) => !('pressure' in point))).toBe(true);
    }
  });

  it('een stylus zonder drukmeting tekent gewoon in de gekozen dikte', async () => {
    await setup(1);
    press('p');
    stylus.draw(pressed.map(([x, y]) => [x!, y!, 0.5]));
    expect(visible().getAttribute('fill')).toBe('none');
    expect(visible().getAttribute('stroke-width')).toBe('2');
  });

  it('rekent alleen de streep opnieuw uit die beweegt, niet de rest van de pagina', async () => {
    await setup(1);
    press('p');
    stylus.draw(pressed);
    stylus.draw(pressed.map(([x, y, p]) => [x! + 200, y! + 300, p!]));
    vi.mocked(penOutline).mockClear();
    press('v');
    const hit = shapes()[1]!.querySelector('path')!;
    const at = (clientX: number, clientY: number) => ({
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX,
      clientY,
    });
    fireEvent.pointerDown(hit, at(330, 460));
    for (let i = 1; i <= 5; i++) fireEvent.pointerMove(overlay(), at(330 + i * 10, 460));
    fireEvent.pointerUp(overlay(), at(380, 460));
    // Alleen de tweede streep (die begint op x = 300 en schuift naar rechts), hooguit één keer per beweging.
    const starts = vi.mocked(penOutline).mock.calls.map(([points]) => points[0]!.x);
    expect(starts).toEqual([310, 320, 330, 340, 350]);
  });

  it('de stylus gaat voor de hand die op het scherm rust', async () => {
    await setup(2);
    press('p');
    const palm = device(3, 'touch');
    // De hand komt eerst neer en schuift wat; dan pas de stylus.
    palm.down([400, 500]);
    palm.move([420, 540]);
    stylus.down(pressed[0]!);
    expect(shapes()).toHaveLength(1);
    palm.move([450, 580]);
    stylus.move(pressed[1]!);
    palm.up([450, 580]);
    stylus.move(pressed[2]!);
    // Een vinger neemt het niet over van de stylus.
    const other = device(4, 'touch', 2);
    other.down([50, 50]);
    other.move([90, 90]);
    other.up([90, 90]);
    stylus.move(pressed[3]!);
    stylus.up(pressed[3]!);
    const strokes = await download();
    expect(strokes).toHaveLength(1);
    const [stroke] = strokes;
    expect(stroke!.kind === 'pen' && stroke!.points.map(({ x }) => x)).toEqual([
      100, 130, 160, 200,
    ]);
  });

  it('ook als de hand op een andere pagina ligt, of net iets versleept', async () => {
    await setup(2);
    press('p');
    const palm = device(3, 'touch', 2);
    palm.down([400, 500]);
    palm.move([420, 540]);
    stylus.down(pressed[0]!);
    palm.move([450, 580]);
    stylus.move(pressed[1]!);
    palm.up([450, 580]);
    stylus.move(pressed[2]!);
    stylus.up(pressed[2]!);
    expect(shapes()).toHaveLength(1);
    expect(pageNr(1).querySelectorAll('[data-annotation]')).toHaveLength(1);
    // De hand sleept een vak mee; de stylus tikt op een lege plek: het vak staat weer waar het stond.
    press('r');
    fireEvent.keyDown(pageNr(2), { key: 'Enter' });
    press('v');
    const box = pageNr(2).querySelector('[data-annotation] rect')!;
    const place = () => box.getAttribute('x');
    const before = place();
    fireEvent.pointerDown(box, {
      button: 0,
      pointerId: 3,
      pointerType: 'touch',
      clientX: 300,
      clientY: 420,
    });
    palm.move([350, 460]);
    expect(place()).not.toBe(before);
    const tip = device(9, 'pen', 2);
    tip.down([20, 20, 0.5]);
    tip.move([60, 60, 0.5]);
    tip.up([60, 60, 0]);
    palm.up([350, 460]);
    expect(place()).toBe(before);
  });
});

describe('"getekend" betekent echt getekend', () => {
  afterEach(() => {
    drawing.hold = null;
  });

  it('data-rendered wordt pas true als de pagina klaar is met tekenen', async () => {
    let release: () => void = () => {};
    drawing.hold = new Promise((resolve) => (release = resolve));
    render(
      <LanguageProvider initial="nl">
        <DocumentProvider load={fakeLoad} unload={() => {}}>
          <Workspace mode="edit" />
        </DocumentProvider>
      </LanguageProvider>,
    );
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['%PDF-1.7 1\n'], 'rapport.pdf')] },
    });
    await screen.findByRole('list', { name: nl.edit.pages });
    const page = () => document.querySelector('.annotate-page')!;
    // De pagina mag tekenen (in beeld, maat bekend), maar het tekenen is nog bezig.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(page().getAttribute('data-rendered')).toBe('false');
    release();
    await waitFor(() => expect(page().getAttribute('data-rendered')).toBe('true'));
    // Opnieuw tekenen (inzoomen): zolang dat bezig is, weer "niet getekend".
    drawing.hold = new Promise((resolve) => (release = resolve));
    fireEvent.click(screen.getByRole('button', { name: nl.pageBar.zoomIn }));
    await waitFor(() => expect(page().getAttribute('data-rendered')).toBe('false'));
    release();
    await waitFor(() => expect(page().getAttribute('data-rendered')).toBe('true'));
  });
});

describe('Bewerken en Redigeren: voortgang en Stoppen', () => {
  it('ook Bewerken heeft Stoppen: niets gedownload, met een gewone melding', async () => {
    await setup(2);
    press('r');
    fireEvent.keyDown(pageNr(2), { key: 'Enter' });
    const work = held(new Uint8Array([37, 80, 68, 70]));
    vi.mocked(buildPdf).mockImplementationOnce(() => work.promise);
    fireEvent.click(button(nl.pages.save));
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));
    fireEvent.click(await screen.findByRole('button', { name: nl.pages.stop }));
    expect(screen.getByText(nl.pages.stopping)).toBeTruthy();
    work.release();
    const stopped = await screen.findByText(nl.pages.stopped);
    // Geen fout of waarschuwing: je koos er zelf voor.
    expect(stopped.closest('[role="alert"]')).toBeNull();
    expect(stopped.classList.contains('page-editor__status')).toBe(true);
    expect(screen.queryByRole('button', { name: nl.pages.stop })).toBeNull();
    expect(downloadPdf).not.toHaveBeenCalled();
  });

  it('Redigeren: de voortgang staat bij Stoppen', async () => {
    await setup(2, 'redact');
    fireEvent.click(button(nl.redact.redact));
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    const work = held(new Uint8Array([37, 80, 68, 70]));
    vi.mocked(buildPdf).mockImplementationOnce(async (_sources, _pages, options) => {
      options!.redaction!.onProgress!(1, 2);
      return work.promise;
    });
    fireEvent.click(button(nl.pages.save));
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));
    const progress = await screen.findByText(format(nl.redact.progress, { done: 1, total: 2 }));
    expect(progress.closest('.save-busy')!.textContent).toContain(nl.pages.stop);
    work.release();
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
  });
});

describe('Bewerken en Redigeren: toetsen zoals overal', () => {
  const label = () => document.querySelector('.zoom-bar__value')!.textContent;

  it('+ − zoomen, 0 terug naar passend', async () => {
    await setup(1);
    // Passend is hier 75%: + naar 100 en 125, − terug naar 100 en passend, nog eens − het
    // overzicht (2 naast elkaar), 0 weer passend.
    press('+');
    press('=');
    expect(label()).toBe('125%');
    press('-');
    press('-');
    expect(label()).toBe('75%');
    press('_');
    expect(label()).toBe('36%');
    press('0');
    expect(label()).toBe('75%');
  });

  it('bij een open venster doen de toetsen niets (ook Delete niet)', async () => {
    await setup(1);
    press('r');
    fireEvent.keyDown(pageNr(1), { key: 'Enter' });
    expect(shapes()).toHaveLength(1);
    // Een open venster: de toetsen doen niets.
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    press('Delete');
    press('v');
    press('+');
    expect(shapes()).toHaveLength(1);
    expect(label()).toBe('75%');
    dialog.remove();
    press('Delete');
    expect(shapes()).toHaveLength(0);
  });
});

describe('Bewerken en Redigeren: bladeren en zoomen boven de pagina’s', () => {
  const pb = nl.pageBar;
  const top = () => document.querySelector<HTMLElement>('.annotate__top')!;
  const position = () => top().querySelector('.page-nav__page')!.textContent;

  it('de blader- en zoombalk staat boven de pagina’s, niet bij het gereedschap', async () => {
    for (const [mode, toolbar] of [
      ['edit', nl.edit.toolbar],
      ['redact', nl.redact.toolbar],
    ] as const) {
      await setup(3, mode);
      const tools = screen.getByRole('toolbar', { name: toolbar });
      expect(within(tools).queryByRole('group', { name: pb.zoom })).toBeNull();
      expect(within(top()).getByRole('heading', { name: nl.merge.result })).toBeTruthy();
      expect(within(top()).getByRole('group', { name: pb.nav })).toBeTruthy();
      expect(within(top()).getByRole('group', { name: pb.zoom })).toBeTruthy();
      expect(position()).toBe(format(pb.page, { n: 1, total: 3 }));
      cleanup();
    }
  });

  it('de knoppen schuiven naar een pagina', async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      if (this.matches('.annotate-pages__item'))
        scrolled.push(this.querySelector('.annotate-pages__caption')!.textContent!);
    };
    try {
      await setup(3);
      expect(button(pb.first).disabled).toBe(true);
      expect(button(pb.previous).disabled).toBe(true);
      fireEvent.click(button(pb.next));
      expect(position()).toBe(format(pb.page, { n: 2, total: 3 }));
      fireEvent.click(button(pb.last));
      expect(position()).toBe(format(pb.page, { n: 3, total: 3 }));
      expect(button(pb.next).disabled).toBe(true);
      expect(button(pb.last).disabled).toBe(true);
      fireEvent.click(button(pb.previous));
      fireEvent.click(button(pb.first));
      expect(position()).toBe(format(pb.page, { n: 1, total: 3 }));
      expect(scrolled).toEqual(['Pagina 2', 'Pagina 3', 'Pagina 2', 'Pagina 1']);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('bij schuiven toont de balk de pagina die bovenaan in beeld staat', async () => {
    await setup(3);
    // Het vaste blok is 100 beeldpunten hoog; de pagina's zijn 480 hoog, met 20 ertussen.
    let offset = 0;
    const rect = (y: number, height: number) =>
      ({ x: 0, y, top: y, bottom: y + height, left: 0, right: 600, width: 600, height }) as DOMRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains('annotate__top')) return rect(0, 100);
      const items = [...document.querySelectorAll('.annotate-pages__item')];
      const index = items.indexOf(this);
      return index >= 0 ? rect(120 + index * 500 - offset, 480) : rect(0, 0);
    });
    try {
      const view = document.querySelector('.workspace__view')!;
      const scrollTo = async (to: number, page: number) => {
        offset = to;
        fireEvent.scroll(view);
        await waitFor(() => expect(position()).toBe(format(pb.page, { n: page, total: 3 })));
      };
      await scrollTo(700, 2);
      // Van pagina 2 staat nog maar een randje (30 beeldpunten) onder het blok: dan is het 3.
      await scrollTo(970, 3);
      await scrollTo(0, 1);
      // Helemaal voorbij de laatste pagina (alles boven het blok): de laatste.
      await scrollTo(1500, 3);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('Bewerken: de volgende zoomstand', () => {
  const fit = { kind: 'fit' } as const;
  const step = (percent: number) => ({ kind: 'step', percent }) as const;
  const overview = (columns: 2 | 3 | 4) => ({ kind: 'overview', columns }) as const;

  it('groter: van het overzicht naar passend, dan de stappen boven passend, tot 400%', () => {
    expect(stepEditZoom(overview(4), 1, 141)).toEqual(overview(3));
    expect(stepEditZoom(overview(3), 1, 141)).toEqual(overview(2));
    expect(stepEditZoom(overview(2), 1, 141)).toEqual(fit);
    expect(stepEditZoom(fit, 1, 141)).toEqual(step(150));
    expect(stepEditZoom(step(150), 1, 141)).toEqual(step(200));
    expect(stepEditZoom(step(400), 1, 141)).toBeNull();
    // Passend al boven 400%: niet groter.
    expect(stepEditZoom(fit, 1, 450)).toBeNull();
  });

  it('kleiner: de stappen zolang ze boven passend liggen, dan passend, dan het overzicht', () => {
    expect(stepEditZoom(step(300), -1, 141)).toEqual(step(200));
    expect(stepEditZoom(step(200), -1, 141)).toEqual(step(150));
    expect(stepEditZoom(step(150), -1, 141)).toEqual(fit);
    expect(stepEditZoom(fit, -1, 141)).toEqual(overview(2));
    expect(stepEditZoom(overview(2), -1, 141)).toEqual(overview(3));
    expect(stepEditZoom(overview(4), -1, 141)).toBeNull();
    // Een stap vlak boven passend (binnen een halve procent) telt als passend.
    expect(stepEditZoom(step(200), -1, 149.8)).toEqual(fit);
    expect(stepEditZoom(step(200), -1, 149)).toEqual(step(150));
  });
});

describe('Bewerken: watermerk', () => {
  const w = nl.edit.watermark;
  const marks = () => [...document.querySelectorAll<SVGTextElement>('.annotate-watermark')];
  const markOn = (n: number) => pageNr(n).querySelector<SVGTextElement>('.annotate-watermark');
  const turnOn = () => fireEvent.click(screen.getByLabelText(w.on));
  const textField = () => document.querySelector<HTMLInputElement>('#watermark-text')!;
  const rangeField = () => screen.getByLabelText(w.rangeLabel) as HTMLInputElement;
  const download = async () => {
    fireEvent.click(button(nl.pages.save));
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    return vi.mocked(buildPdf).mock.calls[0]![2]!;
  };

  it('staat uit; aangezet staat CONCEPT meteen op elke pagina, en gaat mee in de download', async () => {
    await setup(3);
    expect(marks()).toHaveLength(0);
    expect(document.querySelector('#watermark-text')).toBeNull();
    turnOn();
    expect(textField().value).toBe('CONCEPT');
    expect(marks()).toHaveLength(3);
    expect(markOn(2)!.textContent).toBe('CONCEPT');
    // Alleen om te zien: niet voor schermlezers en niet aan te klikken.
    expect(markOn(2)!.getAttribute('aria-hidden')).toBe('true');
    expect(markOn(2)!.getAttribute('pointer-events')).toBe('none');
    // Schuin omhoog langs de diagonaal van de pagina (595 × 842): -54,75°.
    expect(markOn(2)!.getAttribute('transform')).toMatch(/^rotate\(-54\.75\d* /);
    expect(screen.getByText(/Gewijzigd, nog niet gedownload/)).toBeTruthy();

    const options = await download();
    expect(options.watermark).toMatchObject({ text: 'CONCEPT', opacity: 0.3 });
    expect(options.watermark!.keys.size).toBe(3);
    await screen.findByText('Opgeslagen als rapport (bewerkt).pdf.');
    expect(screen.queryByText(/Gewijzigd, nog niet gedownload/)).toBeNull();
  });

  it('een voorbeeld kiezen, eigen tekst, kleur en sterkte: het voorbeeld op de pagina volgt', async () => {
    await setup(1);
    turnOn();
    const preset = button('VERTROUWELIJK');
    fireEvent.click(preset);
    expect(textField().value).toBe('VERTROUWELIJK');
    expect(preset.getAttribute('aria-pressed')).toBe('true');
    expect(button('CONCEPT').getAttribute('aria-pressed')).toBe('false');
    expect(markOn(1)!.textContent).toBe('VERTROUWELIJK');

    fireEvent.input(textField(), { target: { value: 'NIET  VERSPREIDEN' } });
    expect(markOn(1)!.textContent).toBe('NIET VERSPREIDEN');
    expect(preset.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByRole('radio', { name: w.colors.red }));
    fireEvent.click(screen.getByRole('radio', { name: w.strengths.strong }));
    expect(markOn(1)!.getAttribute('fill')).toBe('#d92d20');
    expect(markOn(1)!.getAttribute('fill-opacity')).toBe('0.5');
  });

  it('alleen sommige pagina’s; een bereik dat niet klopt geeft een melding en geen watermerk', async () => {
    await setup(3);
    turnOn();
    // Het veld staat uit tot je "Alleen" kiest, zoals bij Splitsen.
    expect(rangeField().disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: w.range }));
    expect(rangeField().disabled).toBe(false);
    fireEvent.input(rangeField(), { target: { value: '2-3' } });
    expect(markOn(1)).toBeNull();
    expect(markOn(2)).not.toBeNull();
    expect(markOn(3)).not.toBeNull();

    fireEvent.input(rangeField(), { target: { value: '2, 9' } });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Pagina 9 bestaat niet');
    expect(alert.textContent).toContain(w.notApplied);
    expect(rangeField().getAttribute('aria-invalid')).toBe('true');
    expect(marks()).toHaveLength(0);
    expect((await download()).watermark).toBeNull();
  });

  it('weer Alle gekozen: het bereik telt niet meer', async () => {
    await setup(2);
    turnOn();
    fireEvent.click(screen.getByRole('radio', { name: w.range }));
    fireEvent.input(rangeField(), { target: { value: 'onzin' } });
    expect(marks()).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: w.all }));
    expect(rangeField().disabled).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(marks()).toHaveLength(2);
  });

  it('zonder tekst: een melding en geen watermerk', async () => {
    await setup(1);
    turnOn();
    fireEvent.input(textField(), { target: { value: '   ' } });
    expect(screen.getByRole('alert').textContent).toContain(w.noText);
    expect(textField().getAttribute('aria-invalid')).toBe('true');
    expect(marks()).toHaveLength(0);
  });

  it('meldt tekens die niet getekend kunnen worden', async () => {
    await setup(1);
    turnOn();
    fireEvent.input(textField(), { target: { value: 'KOPIE 中' } });
    expect(screen.getByText(format(nl.edit.unsupported, { chars: '中' }))).toBeTruthy();
    expect(markOn(1)!.textContent).toBe('KOPIE ?');
  });

  it('uitzetten haalt het weg; dan is er ook niets gewijzigd', async () => {
    await setup(1);
    turnOn();
    expect(screen.getByText(/Gewijzigd, nog niet gedownload/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(w.on));
    expect(marks()).toHaveLength(0);
    expect(screen.queryByText(/Gewijzigd, nog niet gedownload/)).toBeNull();
  });

  it('staat ook bij Redigeren op de pagina’s (het gaat mee), maar wordt alleen bij Bewerken ingesteld', async () => {
    const { switchTo } = await setup(2);
    turnOn();
    await switchTo('redact');
    expect(marks()).toHaveLength(2);
    expect(screen.queryByLabelText(w.on)).toBeNull();
  });

  it('gaat mee als je bij Pagina’s downloadt', async () => {
    const { showPages } = await setup(2);
    turnOn();
    await showPages();
    fireEvent.click(button(nl.pages.save));
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(buildPdf).mock.calls[0]![2]!.watermark).toMatchObject({ text: 'CONCEPT' });
  });

  it('een nieuw document begint zonder watermerk', async () => {
    await setup(1);
    turnOn();
    fireEvent.click(screen.getByRole('button', { name: nl.document.close }));
    fireEvent.click(screen.getByRole('button', { name: nl.closeDialog.confirm }));
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File([`%PDF-1.7 2\n`], 'nieuw.pdf')] },
    });
    await screen.findByRole('list', { name: nl.edit.pages });
    expect(marks()).toHaveLength(0);
    expect((screen.getByLabelText(w.on) as HTMLInputElement).checked).toBe(false);
  });
});

describe('Bewerken: vrije pen', () => {
  // In jsdom staat elke pagina op (0, 0): een punt op het scherm is een punt in beeldpunten op de
  // pagina, en de streep staat in dezelfde maat.
  const overlay = (n = 1) => pageNr(n).querySelector('svg')!;
  /** De zichtbare lijn van een streep (de eerste is de bredere, onzichtbare om aan te wijzen). */
  const line = (i = 0) => shapes()[i]!.querySelectorAll('path')[1]!;
  /** Alle getallen in het pad: begin (x, y), dan per bocht twee stuurpunten en het eindpunt. */
  const numbers = (i = 0) =>
    line(i)
      .getAttribute('d')!
      .match(/-?[\d.]+/g)!
      .map(Number);
  const curves = (i = 0) => line(i).getAttribute('d')!.split('C').length - 1;
  const ends = (i = 0) => {
    const all = numbers(i);
    return [all.slice(0, 2), all.slice(-2)];
  };
  const init = { button: 0, pointerId: 3, pointerType: 'mouse' };
  /** Een streep: neerzetten op het eerste punt, langs de andere bewegen en optillen. */
  function draw(points: number[][], target: Element = overlay()) {
    const [first, ...rest] = points;
    fireEvent.pointerDown(target, { ...init, clientX: first![0], clientY: first![1] });
    for (const [x, y] of rest)
      fireEvent.pointerMove(overlay(), { ...init, clientX: x, clientY: y });
    const last = points.at(-1)!;
    fireEvent.pointerUp(overlay(), { ...init, clientX: last[0], clientY: last[1] });
  }
  const zigzag = [
    [100, 100],
    [130, 160],
    [160, 110],
    [200, 180],
  ];
  const download = async () => {
    fireEvent.click(button(nl.pages.save));
    fireEvent.click(screen.getByRole('button', { name: nl.saveDialog.download }));
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));
    return vi.mocked(buildPdf).mock.calls[0]![2]!;
  };

  it('slepen tekent een vloeiende streep: één annotatie en één stap om ongedaan te maken', async () => {
    await setup(1);
    fireEvent.click(button(nl.edit.pen));
    expect(button(nl.edit.pen).getAttribute('aria-pressed')).toBe('true');
    expect(overlay().classList.contains('annotate-overlay--pen')).toBe(true);

    // Tijdens het slepen staat het concept er al.
    fireEvent.pointerDown(overlay(), { ...init, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(overlay(), { ...init, clientX: 130, clientY: 160 });
    expect(shapes()).toHaveLength(1);
    for (const [x, y] of zigzag.slice(2)) {
      fireEvent.pointerMove(overlay(), { ...init, clientX: x, clientY: y });
    }
    fireEvent.pointerUp(overlay(), { ...init, clientX: 200, clientY: 180 });

    expect(shapes()).toHaveLength(1);
    expect(within(pageNr(1)).getByRole('button', { name: nl.edit.penOf })).toBeTruthy();
    expect(screen.getByText(/1 annotatie/)).toBeTruthy();
    // Van het eerste naar het laatste punt, in bochten: één per punt na het eerste.
    expect(ends()).toEqual([
      [100, 100],
      [200, 180],
    ]);
    expect(curves()).toBe(3);
    expect(line().getAttribute('stroke-linecap')).toBe('round');
    expect(line().getAttribute('stroke-linejoin')).toBe('round');

    fireEvent.click(button(nl.pages.undo));
    expect(shapes()).toHaveLength(0);
    expect(button(nl.pages.undo).disabled).toBe(true);
    fireEvent.click(button(nl.pages.redo));
    expect(shapes()).toHaveLength(1);
  });

  it('een klik zonder slepen tekent niets, en een krabbeltje van een paar beeldpunten ook niet', async () => {
    await setup(1);
    press('p');
    draw([[100, 100]]);
    expect(shapes()).toHaveLength(0);
    draw([
      [100, 100],
      [102, 101],
    ]);
    expect(shapes()).toHaveLength(0);
    expect(button(nl.pages.undo).disabled).toBe(true);
  });

  it('neemt bij een snelle beweging ook de plekken tussendoor mee', async () => {
    await setup(1);
    press('p');
    fireEvent.pointerDown(overlay(), { ...init, clientX: 100, clientY: 100 });
    // De browser bundelt de bewegingen tot één gebeurtenis; de plekken ertussen staan erbij.
    const move = new MouseEvent('pointermove', { bubbles: true, clientX: 200, clientY: 180 });
    const between = [
      [130, 160],
      [160, 110],
      [200, 180],
    ].map(([clientX, clientY]) => ({ clientX, clientY }));
    Object.defineProperty(move, 'getCoalescedEvents', { value: () => between });
    Object.defineProperty(move, 'pointerId', { value: init.pointerId });
    fireEvent(overlay(), move);
    fireEvent.pointerUp(overlay(), { ...init, clientX: 200, clientY: 180 });
    expect(curves()).toBe(3);
    // Zonder die plekken (een gewone beweging) alleen een recht stuk.
    fireEvent.pointerDown(overlay(), { ...init, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(overlay(), { ...init, clientX: 400, clientY: 380 });
    fireEvent.pointerUp(overlay(), { ...init, clientX: 400, clientY: 380 });
    expect(curves(1)).toBe(1);
  });

  it('houdt na het loslaten alleen de punten die nodig zijn', async () => {
    await setup(1);
    press('p');
    // Bijna recht: de punten ertussen voegen niets toe.
    draw([
      [100, 100],
      [140, 100.1],
      [180, 99.9],
      [220, 100],
    ]);
    expect(curves()).toBe(1);
    expect(ends()).toEqual([
      [100, 100],
      [220, 100],
    ]);
  });

  it('blijft op de pagina: wat je buiten de pagina tekent, komt op de rand', async () => {
    await setup(1);
    press('p');
    draw([
      [100, 100],
      [40, 60],
      [-50, 30],
    ]);
    expect(ends()[1]).toEqual([0, 30]);
    // Ook als je buiten de pagina begint (de aanwijzer is vastgehouden).
    draw([
      [-20, -10],
      [60, 80],
      [90, 40],
    ]);
    expect(ends(1)[0]).toEqual([0, 0]);
  });

  it('geselecteerd: een stippelkader; verschuiven en verwijderen zoals elke annotatie', async () => {
    await setup(1);
    press('p');
    draw(zigzag);
    // Net getekend is hij geselecteerd.
    expect(shapes()[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(shapes()[0]!.querySelector('.annotate-shape__outline')).toBeTruthy();

    // Met Selecteren de streep oppakken (de brede, onzichtbare lijn) en verslepen.
    press('v');
    const hit = shapes()[0]!.querySelector('path')!;
    fireEvent.pointerDown(hit, { ...init, clientX: 130, clientY: 160 });
    fireEvent.pointerMove(overlay(), { ...init, clientX: 150, clientY: 170 });
    fireEvent.pointerUp(overlay(), { ...init, clientX: 150, clientY: 170 });
    expect(ends()).toEqual([
      [120, 110],
      [220, 190],
    ]);
    // De pijltjes schuiven hem, Delete haalt hem weg.
    fireEvent.focus(shapes()[0]!);
    fireEvent.keyDown(shapes()[0]!, { key: 'ArrowLeft', shiftKey: true });
    expect(ends()[0]).toEqual([110, 110]);
    fireEvent.keyDown(shapes()[0]!, { key: 'Delete' });
    expect(shapes()).toHaveLength(0);
  });

  /** Het greepje met deze naam, en zijn midden. */
  const handle = (name: string) =>
    document.querySelector<SVGRectElement>(`[data-handle="${name}"]`)!;
  const middle = (element: Element) => {
    const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((key) =>
      Number(element.getAttribute(key)),
    );
    return [x! + width! / 2, y! + height! / 2];
  };
  /** Een greepje over (dx, dy) beeldpunten verslepen. */
  function pull(name: string, dx: number, dy: number) {
    const [x, y] = middle(handle(name));
    fireEvent.pointerDown(handle(name), { ...init, clientX: x, clientY: y });
    fireEvent.pointerMove(overlay(), { ...init, clientX: x! + dx, clientY: y! + dy });
    fireEvent.pointerUp(overlay(), { ...init, clientX: x! + dx, clientY: y! + dy });
  }

  it('geselecteerd: acht greepjes op het stippelkader, zoals bij een vak', async () => {
    await setup(1);
    press('p');
    draw(zigzag);
    const grips = [...document.querySelectorAll('[data-handle]')];
    expect(grips.map((grip) => grip.getAttribute('data-handle'))).toEqual([
      'nw',
      'n',
      'ne',
      'e',
      'se',
      's',
      'sw',
      'w',
    ]);
    for (const grip of grips) {
      expect(grip.classList.contains(`handle--${grip.getAttribute('data-handle')}`)).toBe(true);
    }
    // Op de hoeken en zijden van het kader: de streep (100–200, 100–180) met 3 + 1 eromheen.
    const frame = shapes()[0]!.querySelector('.annotate-shape__outline')!;
    expect(['x', 'y', 'width', 'height'].map((key) => Number(frame.getAttribute(key)))).toEqual([
      96, 96, 108, 88,
    ]);
    expect(middle(handle('nw'))).toEqual([96, 96]);
    expect(middle(handle('e'))).toEqual([204, 140]);
    expect(middle(handle('se'))).toEqual([204, 184]);
  });

  it('een hoekgreepje vergroot naar verhouding, in één stap om ongedaan te maken', async () => {
    await setup(1);
    press('p');
    draw(zigzag);
    // 50 naar rechts (×1,5) en 10 omlaag (×1,125): de grootste verandering telt, alles ×1,5.
    pull('se', 50, 10);
    expect(ends()).toEqual([
      [100, 100],
      [250, 220],
    ]);
    expect(Number(line().getAttribute('stroke-width'))).toBe(2);
    fireEvent.click(button(nl.pages.undo));
    expect(ends()).toEqual([
      [100, 100],
      [200, 180],
    ]);
    fireEvent.click(button(nl.pages.undo));
    expect(shapes()).toHaveLength(0);
  });

  it('een zijgreepje rekt in één richting; de dikte blijft gelijk', async () => {
    await setup(1);
    press('p');
    draw(zigzag);
    fireEvent.change(screen.getByLabelText(nl.edit.strokeWidth), { target: { value: '6' } });
    pull('e', 30, 25);
    expect(ends()).toEqual([
      [100, 100],
      [230, 180],
    ]);
    pull('n', 5, -20);
    expect(ends()).toEqual([
      [100, 80],
      [230, 180],
    ]);
    expect(Number(line().getAttribute('stroke-width'))).toBe(6);
  });

  it('een rechte streep heeft geen greepjes boven en onder', async () => {
    await setup(1);
    press('p');
    draw([
      [100, 300],
      [200, 301],
      [300, 300],
    ]);
    expect(
      [...document.querySelectorAll('[data-handle]')].map((grip) =>
        grip.getAttribute('data-handle'),
      ),
    ).toEqual(['nw', 'ne', 'e', 'se', 'sw', 'w']);
  });

  it('heel klein gemaakt blijft hij zoals hij was', async () => {
    await setup(1);
    press('p');
    draw(zigzag);
    pull('se', -98, -78);
    expect(shapes()).toHaveLength(1);
    expect(ends()).toEqual([
      [100, 100],
      [200, 180],
    ]);
  });

  it('kleur en dikte: rood als standaard, en achteraf aan te passen', async () => {
    await setup(1);
    press('p');
    expect(button(nl.edit.colors.red).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText(nl.edit.strokeWidth)).toBeTruthy();
    draw(zigzag);
    expect(line().getAttribute('stroke')).toBe('#d92d20');
    const thin = Number(line().getAttribute('stroke-width'));
    fireEvent.click(button(nl.edit.colors.blue));
    expect(line().getAttribute('stroke')).toBe('#2c56c9');
    fireEvent.change(screen.getByLabelText(nl.edit.strokeWidth), { target: { value: '6' } });
    expect(Number(line().getAttribute('stroke-width')) / thin).toBeCloseTo(3, 5);
    // De volgende streep krijgt dezelfde keuze.
    draw([
      [300, 300],
      [340, 360],
      [380, 310],
    ]);
    expect(line(1).getAttribute('stroke')).toBe('#2c56c9');
    expect(Number(line(1).getAttribute('stroke-width')) / thin).toBeCloseTo(3, 5);
  });

  it('inzoomen: de streep groeit mee, ook in dikte', async () => {
    await setup(1);
    press('p');
    draw(zigzag);
    // Passend is één punt op de pagina één beeldpunt (zie testLayout): 2 punten dik.
    expect(Number(line().getAttribute('stroke-width'))).toBe(2);
    fireEvent.click(button(nl.pageBar.zoomIn));
    const scale = Number(pageNr(1).style.width.replace('px', '')) / 595;
    expect(scale).toBeCloseTo(96 / 72, 3);
    expect(Number(line().getAttribute('stroke-width'))).toBeCloseTo(2 * scale, 5);
    const [start, end] = ends();
    expect(start![0]).toBeCloseTo(100 * scale, 1);
    expect(end![1]).toBeCloseTo(180 * scale, 1);
  });

  it('Enter op de pagina plaatst met pen of markeerstift niets: vrij tekenen gaat met een beweging', async () => {
    await setup(1);
    for (const key of ['p', 'm']) {
      press(key);
      fireEvent.keyDown(pageNr(1), { key: 'Enter' });
      expect(shapes(), key).toHaveLength(0);
    }
  });

  it('de markeerstift tekent geel, breed en doorzichtig, met de greepjes van de pen', async () => {
    await setup(1);
    fireEvent.click(button(nl.edit.marker));
    expect(overlay().classList.contains('annotate-overlay--marker')).toBe(true);
    expect(button(nl.edit.colors.yellow).getAttribute('aria-pressed')).toBe('true');
    draw(zigzag);
    expect(within(pageNr(1)).getByRole('button', { name: nl.edit.markerOf })).toBeTruthy();
    expect(line().getAttribute('stroke')).toBe('#ffd60a');
    expect(line().getAttribute('stroke-opacity')).toBe('0.4');
    expect(line().getAttribute('stroke-width')).toBe('12');
    expect(curves()).toBe(3);
    expect(document.querySelectorAll('[data-handle]')).toHaveLength(8);
    pull('se', 50, 10);
    expect(ends()).toEqual([
      [100, 100],
      [250, 220],
    ]);
    // Een streep van de pen is dekkend.
    press('p');
    draw([
      [300, 300],
      [340, 360],
      [380, 310],
    ]);
    expect(line(1).getAttribute('stroke-opacity')).toBeNull();
    const options = await download();
    expect(options.annotations!.map((a) => a.kind)).toEqual(['marker', 'pen']);
  });

  it('een klik met de markeerstift tekent niets, en een bijna rechte streep wordt recht', async () => {
    await setup(1);
    press('m');
    draw([[100, 100]]);
    expect(shapes()).toHaveLength(0);
    draw([
      [-20, 100],
      [140, 100.1],
      [180, 99.9],
      [220, 100],
    ]);
    // Begonnen buiten de pagina: op de rand. Verder alleen begin en eind.
    expect(ends()).toEqual([
      [0, 100],
      [220, 100],
    ]);
    expect(curves()).toBe(1);
  });

  it('de markeerstift heeft zijn eigen diktes, los van die van de pen', async () => {
    await setup(1);
    const field = () => screen.getByLabelText(nl.edit.strokeWidth) as HTMLSelectElement;
    const choices = () => [...field().options].map((option) => Number(option.value));
    press('m');
    expect(choices()).toEqual([8, 12, 16, 24]);
    expect(field().value).toBe('12');
    fireEvent.change(field(), { target: { value: '24' } });
    press('p');
    expect(choices()).toEqual([1, 2, 4, 6]);
    expect(field().value).toBe('2');
    fireEvent.change(field(), { target: { value: '6' } });
    press('m');
    expect(field().value).toBe('24');
    draw(zigzag);
    expect(line().getAttribute('stroke-width')).toBe('24');
    // Achteraf aan te passen, en de volgende krijgt dezelfde dikte.
    fireEvent.change(field(), { target: { value: '8' } });
    expect(line().getAttribute('stroke-width')).toBe('8');
    fireEvent.click(button(nl.edit.select));
    fireEvent.click(button(nl.edit.marker));
    expect(field().value).toBe('8');
  });

  it('gaat mee in de download, met de punten op de pagina', async () => {
    await setup(1);
    press('p');
    draw(zigzag);
    const options = await download();
    expect(options.annotations).toHaveLength(1);
    const stroke = options.annotations![0]!;
    expect(stroke).toMatchObject({ kind: 'pen', color: '#d92d20', strokeWidth: 2 });
    expect(stroke.kind === 'pen' && stroke.points.length).toBe(4);
  });

  it('bij Redigeren staat een streep er alleen: zichtbaar, niet te pakken', async () => {
    const { switchTo } = await setup(1);
    for (const key of ['p', 'm']) {
      press(key);
      draw(zigzag);
    }
    await switchTo('redact');
    expect(shapes()).toHaveLength(0);
    const inert = [...document.querySelectorAll('[data-inert]')];
    expect(inert.map((shape) => shape.getAttribute('class'))).toEqual([
      'annotate-shape annotate-shape--pen',
      'annotate-shape annotate-shape--marker',
    ]);
    for (const shape of inert) expect(shape.getAttribute('aria-hidden')).toBe('true');
  });
});
