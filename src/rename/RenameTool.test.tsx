// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../i18n';
import { format } from '../i18n/format';
import { LanguageProvider } from '../i18n/LanguageContext';
import { held, makeFlaky } from '../lib/testFiles';
import { PdfSaveError, buildPdf, downloadFile, downloadPdf } from '../pdf/save';
import { SETTINGS_PREFIX } from '../lib/storage';
import { DB_STORAGE_KEY, type RenameDb } from './database';
import { cancelSave, confirmSave, saveDialog } from '../components/testSave';
import { openScanReader } from './readText';
import { RenameTool } from './RenameTool';
import { resetRenameState } from './store';

/** Wat er per bestand "gelezen" wordt: de regels van de tekstlaag (of een fout). */
const LETTERS: Record<string, string[] | Error> = {
  'gemeente.pdf': [
    'Gemeente Utrecht',
    'Postbus 16200',
    'Datum: 12 maart 2026',
    'Betreft: Aanslag gemeentelijke belastingen',
  ],
  'bank1.pdf': ['ING Bank N.V.', 'Datum 3-2-2026', 'Betreft: Afschrift'],
  'bank2.pdf': ['ING Bank N.V.', 'Datum 3-2-2026', 'Betreft: Afschrift'],
  'scan.pdf': [],
  'kapot.pdf': new Error('kapot'),
  // De briefdatum ontbreekt in de tekstlaag; alleen een ingangsdatum.
  'premie.pdf': ['Verzekeraar', 'Heerlen,', 'Onderwerp: premieverhoging per 1 januari 2026'],
  'ocr-gemeente.pdf': [],
  'ocr-kapot.pdf': [],
  // Met tekstlaag, maar de briefdatum ontbreekt erin: alleen een datum in de lopende tekst.
  'vaag.pdf': [
    'Verzekeraar',
    'Heerlen,',
    'Onderwerp: premieverhoging per 1 januari 2026',
    'U ziet het 5 januari 2026 terug op uw salarisspecificatie.',
  ],
  'vaag-niets.pdf': ['Verzekeraar', 'Heerlen,', 'U ziet het 5 januari 2026 terug.'],
};

/** Wat de tekstherkenning "ziet" in een scan zonder tekstlaag (of een fout); anders niets. */
const SCANS: Record<string, string[] | Error> = {
  'ocr-gemeente.pdf': ['Gemeente Utrecht', 'Datum: 12 maart 2026', 'Betreft: Aanslag'],
  'ocr-kapot.pdf': new Error('kapot'),
  // De eigen OCR leest de briefdatum wél, met rommel uit de kantlijn ("5 Verzekeraar").
  'vaag.pdf': [
    '5 Verzekeraar',
    'Heerlen,',
    '3 november 2025',
    'Onderwerp: premieverhoging per 1 januari 2026',
    'U ziet het 5 januari 2026 terug op uw salarisspecificatie.',
  ],
  // Hier vindt ook de OCR alleen een vage datum.
  'vaag-niets.pdf': ['Verzekeraar', 'Kantlijn 7 maart 2026'],
};

/**
 * De nagebootste tekstherkenning: of hij opent, en "poortjes" om het openen of het lezen even
 * vast te houden (om te zien wat er intussen op het scherm staat).
 */
const ocr = {
  fail: false,
  opening: null as Promise<void> | null,
  reading: null as Promise<void> | null,
  opened: 0,
  closed: 0,
  read: [] as string[],
};

vi.mock('./readText', () => ({
  readLines: vi.fn(async (file: File) => {
    const lines = LETTERS[file.name];
    if (lines instanceof Error) throw lines;
    return { pageCount: 1, lines: lines ?? [] };
  }),
  openScanReader: vi.fn(async (onStatus?: (progress: number) => void) => {
    onStatus?.(0.4);
    if (ocr.opening) await ocr.opening;
    if (ocr.fail) throw new Error('geen OCR');
    ocr.opened += 1;
    return {
      read: async (file: File) => {
        ocr.read.push(file.name);
        if (ocr.reading) await ocr.reading;
        const lines = SCANS[file.name];
        if (lines instanceof Error) throw lines;
        return lines ?? [];
      },
      close: () => {
        ocr.closed += 1;
      },
    };
  }),
  // Losse PDF's bij samenvoegen: het aantal pagina's staat in de naam ("… 3p.pdf"), anders 1.
  // Met "slot" in de naam is hij beveiligd, met "getekend" ondertekend.
  readFacts: vi.fn(async (file: File) => {
    if (file.name.includes('kapot')) throw new Error('kapot');
    const locked = file.name.includes('slot');
    const signed = file.name.includes('getekend');
    return {
      pageCount: Number(/(\d+)p\.pdf$/.exec(file.name)?.[1] ?? 1),
      protection: locked || signed ? { locked, signed } : null,
    };
  }),
}));

vi.mock('../pdf/save', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../pdf/save')>()),
  downloadFile: vi.fn(),
  downloadPdf: vi.fn(),
  buildPdf: vi.fn(async () => new Uint8Array([1, 2, 3])),
}));

const r = messages.nl.rename;
const pdf = (name: string) => new File([`%PDF-1.7 ${name}`], name, { type: 'application/pdf' });

function setup() {
  render(
    <LanguageProvider initial="nl">
      <RenameTool />
    </LanguageProvider>,
  );
}

/** Opent brieven en wacht tot ze in de tabel staan (de tekstherkenning kan dan nog bezig zijn). */
async function start(...names: string[]) {
  fireEvent.change(document.querySelector('#rename-files')!, {
    target: { files: names.map(pdf) },
  });
  await screen.findByRole('table');
  await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(names.length + 1));
}

/** Opent brieven en wacht tot alles gelezen is, ook met tekstherkenning. */
async function open(...names: string[]) {
  await start(...names);
  await waitFor(() =>
    expect(document.querySelector<HTMLInputElement>('#rename-add')!.disabled).toBe(false),
  );
}

const nameOf = (file: string) =>
  screen.getByLabelText<HTMLInputElement>(`Nieuwe naam voor ${file}`).value;
const row = (file: string) => screen.getByText(file).closest('tr')!;

beforeEach(() => {
  Object.assign(ocr, { fail: false, opening: null, reading: null, opened: 0, closed: 0, read: [] });
  vi.mocked(openScanReader).mockClear();
  vi.mocked(downloadFile).mockClear();
  vi.mocked(downloadPdf).mockClear();
  vi.mocked(buildPdf).mockClear();
});
afterEach(() => {
  cleanup();
  // De stand blijft bewaard buiten het scherm, en de database in de browser; elke test begint leeg.
  resetRenameState();
  window.localStorage.clear();
});

describe('Slim hernoemen', () => {
  it('stelt per brief een naam voor uit datum, afzender en onderwerp', async () => {
    setup();
    await open('gemeente.pdf');
    expect(screen.getByLabelText<HTMLInputElement>('Datum voor gemeente.pdf').value).toBe('260312');
    expect(screen.getByLabelText<HTMLInputElement>('Afzender van gemeente.pdf').value).toBe(
      'Gemeente Utrecht',
    );
    expect(nameOf('gemeente.pdf')).toBe('260312 gemeente utrecht aan.pdf');
    expect(within(row('gemeente.pdf')).getByText('27/27')).toBeTruthy();
    expect(screen.getByText('1 bestand · klaar')).toBeTruthy();
  });

  it('past de naam aan als je een veld verandert, en houdt een eigen naam vast', async () => {
    setup();
    await open('gemeente.pdf');
    fireEvent.input(screen.getByLabelText('Onderwerp van gemeente.pdf'), {
      target: { value: 'OZB' },
    });
    expect(nameOf('gemeente.pdf')).toBe('260312 gemeente utrecht ozb.pdf');
    fireEvent.input(screen.getByLabelText('Datum voor gemeente.pdf'), {
      target: { value: '26-01-05x' },
    });
    expect(nameOf('gemeente.pdf')).toBe('260105 gemeente utrecht ozb.pdf');
    fireEvent.input(screen.getByLabelText('Nieuwe naam voor gemeente.pdf'), {
      target: { value: 'mijn eigen naam' },
    });
    expect(nameOf('gemeente.pdf')).toBe('mijn eigen naam');
  });

  it('kiest een andere gevonden datum uit de lijst', async () => {
    setup();
    await open('bank1.pdf');
    const select = screen.getByLabelText<HTMLSelectElement>('Gevonden datums in bank1.pdf');
    expect([...select.options].map((option) => option.textContent)).toEqual([
      r.candidates,
      '260203 · d-m-j: 3-2-2026',
    ]);
    fireEvent.input(screen.getByLabelText('Datum voor bank1.pdf'), { target: { value: '' } });
    expect(within(row('bank1.pdf')).getByText(/geen datum/)).toBeTruthy();
    fireEvent.change(select, { target: { value: '260203' } });
    expect(nameOf('bank1.pdf')).toBe('260203 ing bank n afschrift.pdf');
  });

  it('een ingangsdatum ("per 1 januari") wordt niet de datum: liever leeg, wel in de lijst', async () => {
    setup();
    await open('premie.pdf');
    expect(screen.getByLabelText<HTMLInputElement>('Datum voor premie.pdf').value).toBe('');
    expect(within(row('premie.pdf')).getByText(/geen datum/)).toBeTruthy();
    expect(row('premie.pdf').classList.contains('rename-table__warn')).toBe(true);
    const select = screen.getByLabelText<HTMLSelectElement>('Gevonden datums in premie.pdf');
    expect([...select.options].map((option) => option.textContent)).toEqual([
      r.candidates,
      '260101 · tekst: per 1 januari 2026',
    ]);
  });

  it('dubbele namen krijgen een volgnummer en een melding; uitvinken haalt dat weg', async () => {
    setup();
    await open('bank1.pdf', 'bank2.pdf');
    expect(nameOf('bank1.pdf')).toBe('260203_01 ing bank n afschrift.pdf');
    expect(nameOf('bank2.pdf')).toBe('260203_02 ing bank n afschrift.pdf');
    fireEvent.click(screen.getByLabelText('bank2.pdf meenemen'));
    expect(nameOf('bank1.pdf')).toBe('260203 ing bank n afschrift.pdf');
  });

  it('meldt een scan waarin ook OCR niets vindt, en een bestand dat niet te lezen is', async () => {
    setup();
    await open('scan.pdf', 'kapot.pdf');
    expect(within(row('scan.pdf')).getByText(r.ocr.empty)).toBeTruthy();
    expect(within(row('kapot.pdf')).getByText(r.readError)).toBeTruthy();
    // Een bestand dat niet te lezen was, gaat niet naar de tekstherkenning.
    expect(ocr.read).toEqual(['scan.pdf']);
    expect(screen.getByText('2 bestanden · 2 zonder datum')).toBeTruthy();
  });

  it('één bestand: downloadt de kopie meteen met de nieuwe naam', async () => {
    setup();
    await open('gemeente.pdf');
    fireEvent.click(screen.getByRole('button', { name: r.download }));
    await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1));
    const [bytes, name, type] = vi.mocked(downloadFile).mock.calls[0]!;
    expect([name, type]).toEqual(['260312 gemeente utrecht aan.pdf', 'application/pdf']);
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe('%PDF-1.7 gemeente.pdf');
  });

  it('downloaden: een bestand dat intussen weg is, geeft een melding met zijn naam en geen download', async () => {
    setup();
    const files = ['gemeente.pdf', 'bank1.pdf'].map(pdf);
    fireEvent.change(document.querySelector('#rename-files')!, { target: { files } });
    await screen.findByRole('table');
    await waitFor(() =>
      expect(document.querySelector<HTMLInputElement>('#rename-add')!.disabled).toBe(false),
    );
    // Na het openen verplaatst of hernoemd: het lezen lukt niet meer.
    makeFlaky(files[1]!, Infinity);
    fireEvent.click(screen.getByRole('button', { name: r.download }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: messages.nl.saveDialog.download }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      format(r.downloadUnreadable, { name: 'bank1.pdf' }),
    );
    expect(downloadFile).not.toHaveBeenCalled();
    // Niets gedownload, dus ook niets als bewaard onthouden: wissen vraagt nog steeds.
    fireEvent.click(screen.getByRole('button', { name: r.clear }));
    expect(screen.getByRole('dialog', { name: r.clearTitle })).toBeTruthy();
  });

  it('meer bestanden: een ZIP met de hernoemde kopieën, zonder wat uitgevinkt is', async () => {
    setup();
    await open('gemeente.pdf', 'bank1.pdf', 'scan.pdf');
    fireEvent.click(screen.getByLabelText('scan.pdf meenemen'));
    fireEvent.click(screen.getByRole('button', { name: r.download }));
    const dialog = screen.getByRole('dialog');
    expect((within(dialog).getByRole('textbox') as HTMLInputElement).value).toMatch(
      /^pdfs-hernoemd_\d{8}_\d{4}$/,
    );
    fireEvent.click(within(dialog).getByRole('button', { name: messages.nl.saveDialog.download }));
    await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1));
    const [zip, name, type] = vi.mocked(downloadFile).mock.calls[0]!;
    expect(type).toBe('application/zip');
    expect(name).toMatch(/^pdfs-hernoemd_\d{8}_\d{4}\.zip$/);
    const files = unzipSync(new Uint8Array(await (zip as Blob).arrayBuffer()));
    expect(Object.keys(files)).toEqual([
      '260312 gemeente utrecht aan.pdf',
      '260203 ing bank n afschrift.pdf',
    ]);
    expect(new TextDecoder().decode(files['260203 ing bank n afschrift.pdf'])).toBe(
      '%PDF-1.7 bank1.pdf',
    );
    expect(await screen.findByText(/2 bestanden gedownload in/)).toBeTruthy();
  });

  it('wissen vraagt eerst, zolang er iets niet gedownload is', async () => {
    setup();
    await open('gemeente.pdf');
    fireEvent.click(screen.getByRole('button', { name: r.clear }));
    expect(screen.getByRole('dialog', { name: r.clearTitle })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: messages.nl.closeDialog.cancel }));
    expect(screen.getByRole('table')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: r.clear }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: r.clear }));
    expect(screen.getByRole('heading', { name: r.openTitle })).toBeTruthy();
  });

  it('de tekst per brief is te tonen en te verbergen, ook allemaal tegelijk', async () => {
    setup();
    await open('gemeente.pdf');
    expect(row('gemeente.pdf').querySelector('pre')!.textContent).toContain('Postbus 16200');
    fireEvent.click(screen.getByRole('button', { name: r.hideText }));
    expect(row('gemeente.pdf').querySelector('pre')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: r.hideAllText }));
    fireEvent.click(screen.getByRole('button', { name: r.showAllText }));
    expect(row('gemeente.pdf').querySelector('pre')).toBeTruthy();
  });
});

describe('Slim hernoemen: de stand blijft', () => {
  it('weggaan (naar een andere taak) en terugkomen: alles staat er nog', async () => {
    setup();
    await open('gemeente.pdf');
    fireEvent.input(screen.getByLabelText('Onderwerp van gemeente.pdf'), {
      target: { value: 'OZB' },
    });
    cleanup();
    setup();
    expect(nameOf('gemeente.pdf')).toBe('260312 gemeente utrecht ozb.pdf');
  });

  it('waarschuwt bij het sluiten van het tabblad, zolang er iets niet gedownload is', async () => {
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    setup();
    expect(leave()).toBe(false);
    await open('gemeente.pdf');
    expect(leave()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: r.download }));
    await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(leave()).toBe(false));
  });
});

describe('Slim hernoemen: de database', () => {
  const d = r.db;
  const stored = (): RenameDb => JSON.parse(window.localStorage.getItem(DB_STORAGE_KEY)!);
  const store = (db: RenameDb) => window.localStorage.setItem(DB_STORAGE_KEY, JSON.stringify(db));
  const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
  const toView = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  /** Een export zoals de HTML-tool hem schrijft; verzonnen namen. */
  const EXPORT = JSON.stringify(
    {
      afzenders: [
        { naam: 'Belastingdienst', triggers: ['belastingdienst'] },
        { naam: 'ING', triggers: ['ing bank'] },
      ],
      onderwerpen: [{ naam: 'Aanslag', triggers: ['aanslag'] }],
    },
    null,
    2,
  );
  const json = (text: string) => new File([text], 'export.json', { type: 'application/json' });
  const importFile = (file: File) =>
    fireEvent.change(document.querySelector('#rename-db-import')!, { target: { files: [file] } });

  it('herkenwoorden gaan vóór de gok; zo’n veld heeft een groene rand tot je het aanpast', async () => {
    store({
      afzenders: [
        { naam: 'Bank', triggers: ['bank'] },
        { naam: 'ING', triggers: ['ing bank'] },
      ],
      onderwerpen: [{ naam: 'Rekening', triggers: ['afschrift'] }],
    });
    setup();
    await open('bank1.pdf', 'gemeente.pdf');
    const sender = field('Afzender van bank1.pdf');
    // Het langste herkenwoord wint ("ing bank", niet "bank").
    expect(sender.value).toBe('ING');
    expect(field('Onderwerp van bank1.pdf').value).toBe('Rekening');
    expect(nameOf('bank1.pdf')).toBe('260203 ing rekening.pdf');
    expect(sender.classList.contains('rename-table__known')).toBe(true);
    expect(document.getElementById(sender.getAttribute('aria-describedby')!)!.textContent).toBe(
      r.known,
    );
    // Zonder herkenwoord in de tekst: de eigen gok, zonder groene rand.
    const gemeente = field('Afzender van gemeente.pdf');
    expect(gemeente.value).toBe('Gemeente Utrecht');
    expect(gemeente.classList.contains('rename-table__known')).toBe(false);

    fireEvent.input(sender, { target: { value: 'ING Bank' } });
    expect(sender.classList.contains('rename-table__known')).toBe(false);
    expect(sender.hasAttribute('aria-describedby')).toBe(false);
  });

  it('wat je invult, wordt onthouden en komt terug als suggestie', async () => {
    setup();
    await open('gemeente.pdf');
    const sender = field('Afzender van gemeente.pdf');
    expect(sender.getAttribute('list')).toBe('rename-senders');
    fireEvent.input(sender, { target: { value: ' Gemeente Utrecht (OZB) ' } });
    // Tijdens het typen nog niet; pas als je het veld verlaat.
    expect(window.localStorage.getItem(DB_STORAGE_KEY)).toBeNull();
    fireEvent.change(sender);
    fireEvent.change(field('Onderwerp van gemeente.pdf'), { target: { value: 'OZB' } });
    // Dezelfde naam met andere hoofdletters komt er niet nog eens bij.
    fireEvent.change(sender, { target: { value: 'gemeente utrecht (ozb)' } });
    expect(stored()).toEqual({
      afzenders: [{ naam: 'Gemeente Utrecht (OZB)', triggers: [] }],
      onderwerpen: [{ naam: 'OZB', triggers: [] }],
    });
    const options = [...document.querySelectorAll('#rename-senders option')];
    expect(options.map((option) => option.getAttribute('value'))).toEqual([
      'Gemeente Utrecht (OZB)',
    ]);
    // Wissen haalt de brieven weg, niet de database.
    fireEvent.click(screen.getByRole('button', { name: r.clear }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: r.clear }));
    expect(stored().afzenders).toHaveLength(1);
  });

  it('bij downloaden: ook wat de tool zelf vond, van de meegenomen brieven', async () => {
    store({
      afzenders: [],
      onderwerpen: [{ naam: 'aanslag gemeentelijke belastingen', triggers: ['x'] }],
    });
    setup();
    await open('gemeente.pdf', 'bank1.pdf', 'scan.pdf');
    fireEvent.click(screen.getByLabelText('bank1.pdf meenemen'));
    // Nog niets aangepast: nog niets onthouden.
    expect(stored().afzenders).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: r.download }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: messages.nl.saveDialog.download,
      }),
    );
    await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(stored().afzenders).toHaveLength(1));
    // Niet de uitgevinkte bankbrief, geen lege velden (de scan zonder tekst), en een bekende naam
    // (op hoofdletters na) niet nog eens.
    expect(stored()).toEqual({
      afzenders: [{ naam: 'Gemeente Utrecht', triggers: [] }],
      onderwerpen: [{ naam: 'aanslag gemeentelijke belastingen', triggers: ['x'] }],
    });
  });

  it('nieuwe herkenwoorden onder Database; Herken opnieuw past ze toe op de geladen brieven', async () => {
    setup();
    await open('gemeente.pdf');
    fireEvent.input(screen.getByLabelText('Nieuwe naam voor gemeente.pdf'), {
      target: { value: 'eigen naam' },
    });
    // De schakelaar blijft staan (wordt niet opnieuw gemaakt), dus de knop houdt de focus.
    const database = screen.getByRole('button', { name: r.views.database });
    database.focus();
    fireEvent.click(database);
    expect(database.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(database);

    fireEvent.click(screen.getByRole('button', { name: d.kinds.afzenders.add }));
    const naam = field('Naam van afzender 1');
    // Een nieuwe regel krijgt meteen de focus.
    expect(document.activeElement).toBe(naam);
    fireEvent.change(naam, { target: { value: 'Gemeente' } });
    fireEvent.change(field('Herkenwoorden van afzender 1'), {
      target: { value: 'postbus 16200' },
    });

    toView(r.views.rename);
    // De lijst met brieven is er nog, met de eigen naam.
    expect(nameOf('gemeente.pdf')).toBe('eigen naam');
    fireEvent.click(screen.getByRole('button', { name: r.recognizeAgain }));
    expect(field('Afzender van gemeente.pdf').value).toBe('Gemeente');
    expect(field('Afzender van gemeente.pdf').classList.contains('rename-table__known')).toBe(true);
    // De eigen naam maakt weer plaats voor het voorstel.
    expect(nameOf('gemeente.pdf')).toBe('260312 gemeente aanslag gem.pdf');
    expect(screen.getByRole('status').textContent).toBe(r.recognized);
  });

  it('regels bewerken en verwijderen; de rij blijft staan terwijl je bewerkt', () => {
    setup();
    toView(r.views.database);
    expect(screen.getAllByText(d.empty)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: d.kinds.onderwerpen.add }));
    fireEvent.click(screen.getByRole('button', { name: d.kinds.onderwerpen.add }));
    const naam = field('Naam van onderwerp 1');
    fireEvent.change(naam, { target: { value: '  Notaris  ' } });
    // Dezelfde rij (het veld is niet opnieuw gemaakt), dus de focus blijft waar hij was.
    expect(field('Naam van onderwerp 1')).toBe(naam);
    expect(naam.value).toBe('Notaris');
    const triggers = field('Herkenwoorden van onderwerp 1');
    fireEvent.change(triggers, { target: { value: 'notaris,  notariaat ,' } });
    expect(triggers.value).toBe('notaris, notariaat');
    expect(stored().onderwerpen).toEqual([
      { naam: 'Notaris', triggers: ['notaris', 'notariaat'] },
      { naam: '', triggers: [] },
    ]);
    expect(screen.getByText('2 onderwerpen')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Verwijderen: onderwerp 1' }));
    expect(stored().onderwerpen).toEqual([{ naam: '', triggers: [] }]);
    expect(field('Naam van onderwerp 1').value).toBe('');
  });

  it('verwijderen kan terug met Ongedaan maken (bedieningsafspraak V10)', () => {
    store({
      afzenders: [
        { naam: 'ing', triggers: ['ing bank'] },
        { naam: '', triggers: ['postbus'] },
        { naam: 'abn', triggers: ['abn amro'] },
      ],
      onderwerpen: [],
    });
    setup();
    toView(r.views.database);
    expect(screen.queryByRole('button', { name: messages.nl.pages.undo })).toBeNull();
    // Na exporteren is een verwijdering niet meer in die export: die melding gaat weg.
    fireEvent.click(screen.getByRole('button', { name: d.export }));
    confirmSave();
    expect(screen.getByRole('status').textContent).toContain('Geëxporteerd');
    // Een regel zonder naam heet naar zijn plaats.
    fireEvent.click(screen.getByRole('button', { name: 'Verwijderen: afzender 2' }));
    expect(screen.getByRole('status').textContent).toBe('Verwijderd: afzender 2. Ongedaan maken');
    fireEvent.click(screen.getByRole('button', { name: 'Verwijderen: afzender 1' }));
    expect(stored().afzenders).toEqual([{ naam: 'abn', triggers: ['abn amro'] }]);
    expect(screen.getByRole('status').textContent).toContain('Verwijderd: ing.');

    // Ongedaan maken zet de laatst verwijderde regel terug op zijn plek, en is dan weg.
    fireEvent.click(screen.getByRole('button', { name: messages.nl.pages.undo }));
    expect(stored().afzenders).toEqual([
      { naam: 'ing', triggers: ['ing bank'] },
      { naam: 'abn', triggers: ['abn amro'] },
    ]);
    expect(field('Herkenwoorden van afzender 1').value).toBe('ing bank');
    expect(screen.queryByRole('button', { name: messages.nl.pages.undo })).toBeNull();
  });

  it('exporteren: eerst het naamvenster (bedieningsafspraak V11)', () => {
    setup();
    toView(r.views.database);
    fireEvent.click(screen.getByRole('button', { name: d.export }));
    expect(within(saveDialog()).getByRole('heading').textContent).toBe(d.saveTitle);
    cancelSave();
    expect(downloadFile).not.toHaveBeenCalled();
    expect(screen.queryByText(/Geëxporteerd/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: d.export }));
    confirmSave('reservekopie');
    expect(vi.mocked(downloadFile).mock.calls[0]![1]).toBe('reservekopie.json');
  });

  it('importeren voegt samen; exporteren geeft het bestand van de HTML-tool', async () => {
    store({ afzenders: [{ naam: 'ing', triggers: ['nl99ingb'] }], onderwerpen: [] });
    setup();
    toView(r.views.database);
    importFile(json(EXPORT));
    expect(
      await screen.findByText('Geïmporteerd en samengevoegd: +1 afzender, +1 onderwerp.'),
    ).toBeTruthy();
    expect(stored()).toEqual({
      afzenders: [
        { naam: 'ing', triggers: ['nl99ingb', 'ing bank'] },
        { naam: 'Belastingdienst', triggers: ['belastingdienst'] },
      ],
      onderwerpen: [{ naam: 'Aanslag', triggers: ['aanslag'] }],
    });
    expect(field('Herkenwoorden van afzender 1').value).toBe('nl99ingb, ing bank');

    fireEvent.click(screen.getByRole('button', { name: d.export }));
    confirmSave();
    expect(downloadFile).toHaveBeenCalledTimes(1);
    const [bytes, name, type] = vi.mocked(downloadFile).mock.calls[0]!;
    expect(name).toMatch(/^pdf-hernoemer-database_\d{8}_\d{4}\.json$/);
    expect(type).toBe('application/json');
    const text = new TextDecoder().decode(bytes as Uint8Array);
    expect(text).toBe(JSON.stringify(stored(), null, 2));
    expect(screen.getByText('Geëxporteerd: 2 afzenders, 1 onderwerp.')).toBeTruthy();

    importFile(json('{"afzenders": []}'));
    expect((await screen.findByRole('alert')).textContent).toBe(d.importError);
    expect(stored().afzenders).toHaveLength(2);
  });

  it('kan de database niet bewaard worden (opslag vol), dan een melding in elke weergave, tot het weer lukt (audit F17)', async () => {
    const warning = () => screen.queryByText(d.unsaved);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('De opslag is vol', 'QuotaExceededError');
    });
    try {
      setup();
      await open('gemeente.pdf');
      expect(warning()).toBeNull();
      // Bij Hernoemen: wat je invult, gaat naar de database; dat lukt nu niet.
      fireEvent.change(field('Afzender van gemeente.pdf'), { target: { value: 'Gemeente' } });
      expect(warning()?.getAttribute('role')).toBe('alert');
      expect(warning()?.classList.contains('compare__warning')).toBe(true);
      toView(r.views.database);
      expect(warning()).toBeTruthy();
      toView(r.views.merge);
      expect(warning()).toBeTruthy();
      toView(r.views.database);
    } finally {
      full.mockRestore();
    }
    // Lukt bewaren weer, dan verdwijnt de melding.
    fireEvent.click(screen.getByRole('button', { name: d.kinds.afzenders.add }));
    expect(warning()).toBeNull();
    expect(stored().afzenders.map((entry) => entry.naam)).toEqual(['Gemeente', '']);
  });

  it('opslag vol door onthouden instellingen van Platte tekst: die maken plaats, zonder melding (audit F17)', async () => {
    const remembered = `${SETTINGS_PREFIX}oud.pdf`;
    window.localStorage.setItem(remembered, JSON.stringify({ zones: {}, saved: 1 }));
    const original = Storage.prototype.setItem;
    // "Vol" zolang er nog onthouden instellingen staan.
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (Object.keys(this).some((k) => k.startsWith(SETTINGS_PREFIX))) {
        throw new DOMException('De opslag is vol', 'QuotaExceededError');
      }
      original.call(this, key, value);
    });
    try {
      setup();
      toView(r.views.database);
      fireEvent.click(screen.getByRole('button', { name: d.kinds.afzenders.add }));
      expect(screen.queryByText(d.unsaved)).toBeNull();
      expect(window.localStorage.getItem(remembered)).toBeNull();
      expect(stored().afzenders).toHaveLength(1);
    } finally {
      full.mockRestore();
    }
  });
});

describe('Slim hernoemen: samenvoegen', () => {
  const m = r.merge;
  const toView = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  /** De nieuwe namen in de volgorde van de lijst. */
  const order = () =>
    [...document.querySelectorAll('.rename-merge tbody .rename-table__file')].map(
      (cell) => cell.firstChild!.textContent,
    );
  const addExtras = async (...names: string[]) => {
    fireEvent.change(document.querySelector('#rename-merge-add')!, {
      target: { files: names.map(pdf) },
    });
    await screen.findByText(names.length === 1 ? m.addedOne : `${names.length} PDF’s toegevoegd.`);
  };
  const up = (name: string) => screen.getByRole('button', { name: `${name} omhoog` });
  const down = (name: string) => screen.getByRole('button', { name: `${name} omlaag` });
  const GEMEENTE = '260312 gemeente utrecht aan.pdf';
  const BANK = '260203 ing bank n afschrift.pdf';

  it('op datum: de nieuwste eerst, zonder datum onderaan; aan/uit los van meenemen', async () => {
    setup();
    await open('scan.pdf', 'bank1.pdf', 'gemeente.pdf', 'kapot.pdf');
    // Bij Hernoemen uitgevinkt: bij samenvoegen staat hij gewoon aan.
    fireEvent.click(screen.getByLabelText('bank1.pdf meenemen'));
    toView(r.views.merge);
    expect(order()).toEqual([GEMEENTE, BANK, 'naamloos_01.pdf', 'naamloos_02.pdf']);
    expect(screen.getByLabelText<HTMLInputElement>(`${BANK} samenvoegen`).checked).toBe(true);
    // Niet te lezen: niet samen te voegen.
    const kapot = screen.getByLabelText<HTMLInputElement>('naamloos_02.pdf samenvoegen');
    expect([kapot.checked, kapot.disabled]).toEqual([false, true]);
    expect(
      screen.getByText('3 bestanden · 3 pagina’s · eerst de nieuwste, als laatste de oudste'),
    ).toBeTruthy();
    fireEvent.click(screen.getByLabelText(`${BANK} samenvoegen`));
    expect(screen.getByText(/^2 bestanden · 2 pagina’s/)).toBeTruthy();
  });

  it('een aangepaste datum schuift mee, tot je zelf schuift; Sorteer op datum zet het terug', async () => {
    setup();
    await open('gemeente.pdf', 'bank1.pdf');
    toView(r.views.merge);
    expect(order()).toEqual([GEMEENTE, BANK]);
    expect((screen.getByRole('button', { name: m.sort }) as HTMLButtonElement).disabled).toBe(true);

    // Een half ingevulde datum telt niet: onderaan.
    toView(r.views.rename);
    fireEvent.input(screen.getByLabelText('Datum voor bank1.pdf'), { target: { value: '2604' } });
    toView(r.views.merge);
    expect(order()).toEqual([GEMEENTE, '2604 ing bank n afschrift.pdf']);

    toView(r.views.rename);
    fireEvent.input(screen.getByLabelText('Datum voor bank1.pdf'), { target: { value: '260401' } });
    toView(r.views.merge);
    const bank = '260401 ing bank n afschrift.pdf';
    expect(order()).toEqual([bank, GEMEENTE]);

    // Zelf schuiven; de focus blijft op een pijl van dezelfde brief (bovenaan: de pijl omlaag).
    fireEvent.click(up(GEMEENTE));
    expect(order()).toEqual([GEMEENTE, bank]);
    expect(document.activeElement).toBe(down(GEMEENTE));
    fireEvent.click(down(GEMEENTE));
    fireEvent.click(up(GEMEENTE));
    expect(document.activeElement).toBe(down(GEMEENTE));
    // Een nieuwe datum verandert de eigen volgorde niet meer.
    toView(r.views.rename);
    fireEvent.input(screen.getByLabelText('Datum voor bank1.pdf'), { target: { value: '260501' } });
    toView(r.views.merge);
    expect(order()).toEqual([GEMEENTE, '260501 ing bank n afschrift.pdf']);

    fireEvent.click(screen.getByRole('button', { name: m.sort }));
    expect(order()).toEqual(['260501 ing bank n afschrift.pdf', GEMEENTE]);
  });

  it('losse, al hernoemde PDF’s: datum uit de naam, label extern; eigen volgorde houdt ze onderaan', async () => {
    setup();
    toView(r.views.merge);
    expect(screen.getByText(m.empty)).toBeTruthy();
    await addExtras('260501 notaris akte 3p.pdf', 'losse scan.pdf', '260101 kapot.pdf');
    expect(order()).toEqual(['260501 notaris akte 3p.pdf', '260101 kapot.pdf', 'losse scan.pdf']);
    expect(screen.getAllByText(m.external)).toHaveLength(3);
    expect(screen.getByText(/^2 bestanden · 4 pagina’s/)).toBeTruthy();

    // Na zelf schuiven komen nieuwe PDF's onderaan, ook met een nieuwere datum.
    fireEvent.click(down('260501 notaris akte 3p.pdf'));
    await addExtras('261231 nieuw.pdf');
    expect(order()).toEqual([
      '260101 kapot.pdf',
      '260501 notaris akte 3p.pdf',
      'losse scan.pdf',
      '261231 nieuw.pdf',
    ]);

    fireEvent.click(screen.getByRole('button', { name: m.clearExtras }));
    expect(screen.getByText(m.empty)).toBeTruthy();
    expect(screen.queryByRole('button', { name: m.clearExtras })).toBeNull();
  });

  it('samenvoegen: de gekozen PDF’s in volgorde, met een bladwijzer per brief', async () => {
    setup();
    await open('gemeente.pdf', 'bank1.pdf');
    toView(r.views.merge);
    await addExtras('260101 oud 2p.pdf');
    fireEvent.click(screen.getByLabelText(`${BANK} samenvoegen`));
    fireEvent.click(screen.getByRole('button', { name: m.download }));
    const dialog = screen.getByRole('dialog', { name: m.saveTitle });
    expect((within(dialog).getByRole('textbox') as HTMLInputElement).value).toBe(
      '260101-260312 samengevoegd',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: messages.nl.saveDialog.download }));
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledTimes(1));

    const [sources, pages, options] = vi.mocked(buildPdf).mock.calls[0]!;
    const fileOf = (doc: number) => new TextDecoder().decode(sources.get(doc));
    // Alle pagina's van elk bestand, op volgorde van de lijst, met unieke sleutels.
    expect(pages.map((page) => [fileOf(page.doc), page.source, page.key])).toEqual([
      ['%PDF-1.7 gemeente.pdf', 0, 0],
      ['%PDF-1.7 260101 oud 2p.pdf', 0, 1],
      ['%PDF-1.7 260101 oud 2p.pdf', 1, 2],
    ]);
    expect(options!.bookmarks!.map((mark) => [fileOf(mark.doc), mark.title])).toEqual([
      ['%PDF-1.7 gemeente.pdf', '260312 gemeente utrecht aan'],
      ['%PDF-1.7 260101 oud 2p.pdf', '260101 oud 2p'],
    ]);
    expect(vi.mocked(downloadPdf).mock.calls[0]).toEqual([
      new Uint8Array([1, 2, 3]),
      '260101-260312 samengevoegd.pdf',
    ]);
    expect(screen.getByText('Opgeslagen als 260101-260312 samengevoegd.pdf.')).toBeTruthy();

    // Zonder bladwijzers; en een fout van het opslaan wordt gemeld.
    fireEvent.click(screen.getByLabelText(m.bookmarks));
    vi.mocked(buildPdf).mockRejectedValueOnce(new PdfSaveError('encrypted'));
    fireEvent.click(screen.getByRole('button', { name: m.download }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: messages.nl.saveDialog.download,
      }),
    );
    expect((await screen.findByRole('alert')).textContent).toBe(messages.nl.pages.errors.encrypted);
    expect(vi.mocked(buildPdf).mock.calls[1]![2]).toEqual({ signal: expect.anything() });
  });

  it('een beveiligde PDF: eerst vragen, één keer, alleen als hij meedoet', async () => {
    const u = messages.nl.unlock;
    const question = () => screen.queryByRole('dialog', { name: u.title });
    const naming = () => screen.queryByRole('dialog', { name: m.saveTitle });
    setup();
    await open('gemeente.pdf');
    toView(r.views.merge);
    await addExtras('260101 slot getekend.pdf');

    // Uitgevinkt doet hij niet mee: dan ook geen vraag.
    fireEvent.click(screen.getByLabelText('260101 slot getekend.pdf samenvoegen'));
    fireEvent.click(screen.getByRole('button', { name: m.download }));
    expect(question()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: messages.nl.saveDialog.cancel }));

    fireEvent.click(screen.getByLabelText('260101 slot getekend.pdf samenvoegen'));
    fireEvent.click(screen.getByRole('button', { name: m.download }));
    expect(question()!.textContent).toContain('260101 slot getekend.pdf is beveiligd');
    expect(question()!.textContent).toContain(u.signedOne);
    fireEvent.click(screen.getByRole('button', { name: messages.nl.saveDialog.cancel }));
    expect(question()).toBeNull();
    expect(naming()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: m.download }));
    fireEvent.click(screen.getByRole('button', { name: u.confirm }));
    expect(naming()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: messages.nl.saveDialog.cancel }));
    fireEvent.click(screen.getByRole('button', { name: m.download }));
    expect(question()).toBeNull();
    expect(naming()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: messages.nl.saveDialog.cancel }));

    // Weg en opnieuw toegevoegd: dan is het een nieuw geopend bestand.
    fireEvent.click(screen.getByRole('button', { name: m.clearExtras }));
    await addExtras('260101 slot.pdf');
    fireEvent.click(screen.getByRole('button', { name: m.download }));
    expect(question()!.textContent).toContain('260101 slot.pdf is beveiligd');
    expect(question()!.textContent).not.toContain(u.signedOne);
    expect(buildPdf).not.toHaveBeenCalled();
  });

  it('een ondertekende PDF zonder beveiliging: één keer waarschuwen', async () => {
    const s = messages.nl.signature;
    const warning = () => screen.queryByRole('dialog', { name: s.title });
    setup();
    await open('gemeente.pdf');
    toView(r.views.merge);
    await addExtras('260101 getekend.pdf');
    fireEvent.click(screen.getByRole('button', { name: m.download }));
    expect(warning()!.textContent).toContain('260101 getekend.pdf heeft een digitale handtekening');
    fireEvent.click(screen.getByRole('button', { name: s.confirm }));
    expect(screen.getByRole('dialog', { name: m.saveTitle })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: messages.nl.saveDialog.cancel }));
    fireEvent.click(screen.getByRole('button', { name: m.download }));
    expect(warning()).toBeNull();
  });

  it('Wissen (ook bij Hernoemen) haalt de losse PDF’s en de eigen volgorde weg', async () => {
    setup();
    await open('gemeente.pdf', 'bank1.pdf');
    toView(r.views.merge);
    await addExtras('260101 oud.pdf');
    fireEvent.click(up(BANK));
    toView(r.views.rename);
    fireEvent.click(screen.getByRole('button', { name: r.clear }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: r.clear }));
    toView(r.views.merge);
    expect(screen.getByText(m.empty)).toBeTruthy();
    toView(r.views.rename);
    await open('gemeente.pdf', 'bank1.pdf');
    toView(r.views.merge);
    // Weer op datum (er is geen eigen volgorde meer om terug te zetten).
    expect(order()).toEqual([GEMEENTE, BANK]);
    expect((screen.getByRole('button', { name: m.sort }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Slim hernoemen: tekstherkenning (OCR)', () => {
  const o = r.ocr;
  const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
  /** Een poortje: de nagebootste OCR wacht tot `open()` wordt aangeroepen. */
  const gate = () => {
    let open = () => {};
    const promise = new Promise<void>((resolve) => (open = resolve));
    return { promise, open };
  };

  it('een scan zonder tekstlaag krijgt toch een naam; alleen scans, met één herkenner', async () => {
    window.localStorage.setItem(
      DB_STORAGE_KEY,
      JSON.stringify({ afzenders: [], onderwerpen: [{ naam: 'OZB', triggers: ['aanslag'] }] }),
    );
    setup();
    await open('bank1.pdf', 'ocr-gemeente.pdf', 'scan.pdf');
    expect(ocr.read).toEqual(['ocr-gemeente.pdf', 'scan.pdf']);
    expect([ocr.opened, ocr.closed]).toEqual([1, 1]);

    expect(value('Datum voor ocr-gemeente.pdf')).toBe('260312');
    expect(value('Afzender van ocr-gemeente.pdf')).toBe('Gemeente Utrecht');
    // Ook de database werkt op de herkende tekst.
    const subject = screen.getByLabelText('Onderwerp van ocr-gemeente.pdf');
    expect((subject as HTMLInputElement).value).toBe('OZB');
    expect(subject.classList.contains('rename-table__known')).toBe(true);
    expect(nameOf('ocr-gemeente.pdf')).toBe('260312 gemeente utrecht ozb.pdf');
    expect(within(row('ocr-gemeente.pdf')).getByText(o.done)).toBeTruthy();
    expect(row('ocr-gemeente.pdf').querySelector('pre')!.textContent).toContain('Betreft: Aanslag');
    expect(within(row('scan.pdf')).getByText(o.empty)).toBeTruthy();
    // Een brief met tekstlaag krijgt geen melding over OCR.
    expect(within(row('bank1.pdf')).queryByText(/OCR/)).toBeNull();
    expect(screen.getByText('3 bestanden · 1 zonder datum')).toBeTruthy();
  });

  it('zonder scans wordt de tekstherkenning niet geopend', async () => {
    setup();
    await open('gemeente.pdf', 'bank1.pdf');
    expect(openScanReader).not.toHaveBeenCalled();
  });

  it('tijdens de herkenning: voortgang, en wat je intussen typt blijft staan', async () => {
    const opening = gate();
    const reading = gate();
    ocr.opening = opening.promise;
    ocr.reading = reading.promise;
    setup();
    await start('ocr-gemeente.pdf');
    expect(await screen.findByText('1 bestand · Tekstherkenning laden… 40%')).toBeTruthy();
    opening.open();
    expect(
      await screen.findByText('1 bestand · Tekst herkennen (OCR)… brief 1 van 1'),
    ).toBeTruthy();
    expect(within(row('ocr-gemeente.pdf')).getByText(o.waiting)).toBeTruthy();
    expect((screen.getByRole('button', { name: r.download }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.input(screen.getByLabelText('Onderwerp van ocr-gemeente.pdf'), {
      target: { value: 'Eigen onderwerp' },
    });
    fireEvent.input(screen.getByLabelText('Datum voor ocr-gemeente.pdf'), {
      target: { value: '260101' },
    });
    reading.open();
    await waitFor(() => expect(within(row('ocr-gemeente.pdf')).getByText(o.done)).toBeTruthy());
    // Zelf getypt blijft; wat je niet aanraakte, vult de herkenning in.
    expect(value('Onderwerp van ocr-gemeente.pdf')).toBe('Eigen onderwerp');
    expect(value('Datum voor ocr-gemeente.pdf')).toBe('260101');
    expect(value('Afzender van ocr-gemeente.pdf')).toBe('Gemeente Utrecht');
    expect(screen.getByText('1 bestand · klaar')).toBeTruthy();
  });

  it('zonder duidelijke briefdatum zoekt OCR de datum; alleen een duidelijke datum telt', async () => {
    setup();
    await open('gemeente.pdf', 'vaag.pdf', 'vaag-niets.pdf');
    // Met "Datum:" in de tekstlaag is OCR niet nodig.
    expect(ocr.read).toEqual(['vaag.pdf', 'vaag-niets.pdf']);

    expect(value('Datum voor vaag.pdf')).toBe('251103');
    expect(within(row('vaag.pdf')).getByText(o.dateFound)).toBeTruthy();
    const options = (file: string) =>
      [...screen.getByLabelText<HTMLSelectElement>(`Gevonden datums in ${file}`).options].map(
        (option) => option.textContent,
      );
    expect(options('vaag.pdf')).toEqual([
      r.candidates,
      '251103 · tekst: 3 november 2025 · OCR',
      '260105 · tekst: 5 januari 2026',
      '260101 · tekst: per 1 januari 2026',
    ]);
    // Afzender, onderwerp en de getoonde tekst blijven uit de tekstlaag (zonder kantlijnrommel).
    expect(value('Afzender van vaag.pdf')).toBe('Verzekeraar');
    expect(value('Onderwerp van vaag.pdf')).toBe('premieverhoging per 1 januari 2026');
    expect(row('vaag.pdf').querySelector('pre')!.textContent).not.toContain('3 november 2025');

    // Vindt ook de OCR alleen een vage datum, dan blijft het zoals het was, zonder melding.
    expect(value('Datum voor vaag-niets.pdf')).toBe('260105');
    expect(row('vaag-niets.pdf').querySelector('.rename-table__problem')).toBeNull();
    expect(options('vaag-niets.pdf')).toEqual([
      r.candidates,
      '260105 · tekst: 5 januari 2026',
      '260307 · tekst: 7 maart 2026 · OCR',
    ]);
  });

  it('datum zoeken met OCR: voortgang, en een zelf ingevulde datum blijft staan', async () => {
    const reading = gate();
    ocr.reading = reading.promise;
    setup();
    await start('vaag.pdf');
    expect(
      await screen.findByText('1 bestand · Tekst herkennen (OCR)… brief 1 van 1'),
    ).toBeTruthy();
    expect(within(row('vaag.pdf')).getByText(o.dateWaiting)).toBeTruthy();
    fireEvent.input(screen.getByLabelText('Datum voor vaag.pdf'), { target: { value: '251104' } });
    reading.open();
    await waitFor(() => expect(within(row('vaag.pdf')).getByText(o.dateFound)).toBeTruthy());
    expect(value('Datum voor vaag.pdf')).toBe('251104');
  });

  it('werkt de herkenning niet bij het zoeken naar de datum, dan blijft de datum staan', async () => {
    ocr.fail = true;
    setup();
    await open('vaag.pdf');
    expect(value('Datum voor vaag.pdf')).toBe('260105');
    expect(within(row('vaag.pdf')).getByText(o.dateFailed)).toBeTruthy();
  });

  it('werkt de herkenning niet, dan een melding en vul je zelf in', async () => {
    setup();
    await open('ocr-kapot.pdf', 'ocr-gemeente.pdf');
    // Eén scan mislukt, de ander lukt gewoon.
    expect(within(row('ocr-kapot.pdf')).getByText(o.failed)).toBeTruthy();
    expect(within(row('ocr-gemeente.pdf')).getByText(o.done)).toBeTruthy();
    expect(ocr.closed).toBe(1);
    cleanup();
    resetRenameState();

    // De herkenner zelf laadt niet: alle scans krijgen de melding, de rest werkt gewoon.
    ocr.fail = true;
    setup();
    await open('ocr-gemeente.pdf', 'gemeente.pdf');
    expect(within(row('ocr-gemeente.pdf')).getByText(o.failed)).toBeTruthy();
    expect(value('Afzender van ocr-gemeente.pdf')).toBe('');
    expect(nameOf('gemeente.pdf')).toBe('260312 gemeente utrecht aan.pdf');
    expect((screen.getByRole('button', { name: r.download }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe('Slim hernoemen: bekijken', () => {
  it('opent per brief het voorbeeldvenster, met de nieuwe naam bovenaan', async () => {
    setup();
    await open('gemeente.pdf', 'kapot.pdf');
    // Een bestand dat niet te lezen was, is ook niet te bekijken.
    expect(screen.queryByRole('button', { name: 'kapot.pdf bekijken' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'gemeente.pdf bekijken' }));
    const dialog = screen.getByRole('dialog', {
      name: '260312 gemeente utrecht aan.pdf · gemeente.pdf',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: messages.nl.preview.close }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Slim hernoemen: weggaan tijdens het samenvoegen', () => {
  it('er komt geen download meer, en het opslaan wordt afgebroken', async () => {
    setup();
    await open('gemeente.pdf', 'bank1.pdf');
    fireEvent.click(screen.getByRole('button', { name: r.views.merge }));
    fireEvent.click(screen.getByLabelText('260203 ing bank n afschrift.pdf samenvoegen'));
    const work = held(new Uint8Array([1, 2, 3]));
    vi.mocked(buildPdf).mockImplementationOnce(() => work.promise);
    fireEvent.click(screen.getByRole('button', { name: r.merge.download }));
    const dialog = screen.getByRole('dialog', { name: r.merge.saveTitle });
    fireEvent.click(within(dialog).getByRole('button', { name: messages.nl.saveDialog.download }));
    await waitFor(() => expect(buildPdf).toHaveBeenCalledTimes(1));
    const abort = vi.spyOn(AbortController.prototype, 'abort');
    cleanup();
    // Preact ruimt een weggehaald scherm een tikje later op: wachten tot er afgebroken is.
    await waitFor(() => expect(abort).toHaveBeenCalled());
    abort.mockRestore();
    expect(vi.mocked(buildPdf).mock.calls[0]![2]!.signal!.aborted).toBe(true);
    work.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(downloadPdf).not.toHaveBeenCalled();
  });
});

describe('Slim hernoemen: Stoppen tijdens het samenvoegen', () => {
  it('niets gedownload, met een gewone melding', async () => {
    const nl = messages.nl;
    setup();
    await open('gemeente.pdf', 'bank1.pdf');
    fireEvent.click(screen.getByRole('button', { name: r.views.merge }));
    fireEvent.click(screen.getByLabelText('260203 ing bank n afschrift.pdf samenvoegen'));
    const work = held(new Uint8Array([1, 2, 3]));
    vi.mocked(buildPdf).mockImplementationOnce(() => work.promise);
    fireEvent.click(screen.getByRole('button', { name: r.merge.download }));
    const dialog = screen.getByRole('dialog', { name: r.merge.saveTitle });
    fireEvent.click(within(dialog).getByRole('button', { name: nl.saveDialog.download }));
    expect(await screen.findByText(r.merge.saving, { selector: 'p' })).toBeTruthy();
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
});
