import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { LOCK_NAMES, lockPdf, makePdfToLock, type Lock } from '../src/pdf/testLocked';
import { SLOW, messages, openPage, openPdf } from './helpers';
import { drag, openRedactWith, textOf } from './redact-helpers';

/**
 * PDF's die zonder wachtwoord opengaan maar beveiligd zijn tegen wijzigen: op elke plek waar je
 * opslaat eerst de vraag, daarna een gewone PDF zonder beveiliging. Met het echte qpdf in de browser.
 * Onderaan: ondertekende PDF's zonder beveiliging, met dezelfde vraag vooraf.
 */

const nl = messages.nl;

type Options = Parameters<typeof makePdfToLock>[0] & { lock?: Lock | null; password?: string };

/** Een beveiligde PDF (met `lock: null` een gewone), klaar om te kiezen. */
async function pdf(name: string, { lock = 'aes-256', password, ...options }: Options = {}) {
  const plain = await makePdfToLock(options);
  const bytes = lock ? await lockPdf(plain, lock, password) : plain;
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) };
}

const question = (page: Page) => page.getByRole('dialog', { name: nl.unlock.title });
const warning = (page: Page) => page.getByRole('dialog', { name: nl.signature.title });
const agree = (page: Page) =>
  question(page).getByRole('button', { name: nl.unlock.confirm }).click();
const saveButton = (page: Page) => page.getByRole('button', { name: nl.pages.save, exact: true });
const confirmName = (page: Page) =>
  page
    .getByRole('dialog')
    .getByRole('button', { name: nl.saveDialog.download, exact: true })
    .click();

/** Klikt, zegt ja op de vraag, bevestigt de naam en geeft de bytes van de download. */
async function unlockAndSave(page: Page, button: Locator): Promise<Buffer> {
  await button.click();
  await agree(page);
  const [download] = await Promise.all([page.waitForEvent('download', SLOW), confirmName(page)]);
  return readFileSync((await download.path())!);
}

/** pdf-lib weigert een beveiligd bestand: lukt het inlezen, dan is de beveiliging eraf. */
async function expectUnlocked(bytes: Uint8Array, pages: string[]) {
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBe(pages.length);
  expect((await textOf(Buffer.from(bytes))).map((text) => text.trim())).toEqual(pages);
  return doc;
}

/** Houdt bij wat er gedownload wordt en of qpdf geladen is. */
function watch(page: Page) {
  const seen = { downloads: [] as string[], qpdf: 0 };
  page.on('download', (download) => seen.downloads.push(download.suggestedFilename()));
  page.on('request', (request) => {
    if (/qpdf-[^/]*\.wasm/.test(request.url())) seen.qpdf += 1;
  });
  return seen;
}

test.describe('Beveiliging verwijderen en opslaan', () => {
  for (const lock of LOCK_NAMES) {
    test(`Pagina’s: ${lock}, met behoud van tekst en titel`, async ({ page }) => {
      const seen = watch(page);
      await openPdf(page, '/#/pages', await pdf('rapport.pdf', { lock }), { lang: 'nl' });
      await saveButton(page).click();
      await expect(question(page)).toContainText('rapport.pdf is beveiligd tegen wijzigen.');
      await expect(question(page)).not.toContainText(nl.unlock.signedOne);
      expect(seen.qpdf).toBe(0);
      await question(page).getByRole('button', { name: nl.saveDialog.cancel }).click();

      const doc = await expectUnlocked(await unlockAndSave(page, saveButton(page)), [
        'Pagina 1',
        'Pagina 2',
      ]);
      expect(doc.getTitle()).toBe('Jaarverslag één');
      expect(seen.downloads).toEqual(['rapport (bewerkt).pdf']);

      // De tweede keer geen vraag meer: meteen het naamvenster.
      await saveButton(page).click();
      await expect(page.getByRole('dialog', { name: nl.saveDialog.saveTitle })).toBeVisible();
    });
  }

  test('Uitpakken, met een handtekening: de vraag zegt dat die ongeldig wordt', async ({
    page,
  }) => {
    const file = await pdf('contract.pdf', { signature: 'signed' });
    await openPdf(page, '/#/pages', file, { lang: 'nl' });
    await page.getByRole('option').nth(1).locator('.select-box').click();
    const extract = page.getByRole('button', { name: nl.pages.extract, exact: true });
    await extract.click();
    await expect(question(page)).toContainText(nl.unlock.signedOne);
    await question(page).getByRole('button', { name: nl.saveDialog.cancel }).click();
    await expectUnlocked(await unlockAndSave(page, extract), ['Pagina 2']);
  });

  test('een leeg veld voor een handtekening telt niet als handtekening', async ({ page }) => {
    const file = await pdf('formulier.pdf', { signature: 'empty' });
    await openPdf(page, '/#/pages', file, { lang: 'nl' });
    await saveButton(page).click();
    await expect(question(page)).toContainText('formulier.pdf is beveiligd');
    await expect(question(page)).not.toContainText(nl.unlock.signedOne);
  });

  test('Samenvoegen: noemt alleen de beveiligde bestanden', async ({ page }) => {
    await openPage(page, '/#/merge', { lang: 'nl' });
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles([
        await pdf('gewoon.pdf', { lock: null, pages: 1 }),
        await pdf('een.pdf', { lock: 'aes-128', pages: 1 }),
        await pdf('twee.pdf', { lock: 'rc4-128', pages: 2 }),
      ]);
    const button = page.getByRole('button', { name: nl.merge.download });
    await expect(button).toBeEnabled(SLOW);
    await button.click();
    await expect(question(page)).toContainText('beveiligd tegen wijzigen: een.pdf, twee.pdf.');
    await question(page).getByRole('button', { name: nl.saveDialog.cancel }).click();
    await expectUnlocked(await unlockAndSave(page, button), [
      'Pagina 1',
      'Pagina 1',
      'Pagina 1',
      'Pagina 2',
    ]);
  });

  test('Splitsen: alle delen in een ZIP, en daarna een los deel', async ({ page }) => {
    await openPdf(page, '/#/split', await pdf('rapport.pdf'), { lang: 'nl' });
    const zip = unzipSync(
      new Uint8Array(await unlockAndSave(page, page.getByRole('button', { name: /ZIP/ }))),
    );
    expect(Object.keys(zip)).toHaveLength(2);
    for (const [i, bytes] of Object.values(zip).entries()) {
      await expectUnlocked(bytes, [`Pagina ${i + 1}`]);
    }
    // Een los deel vraagt geen naam, en nu ook niets meer over de beveiliging.
    const [download] = await Promise.all([
      page.waitForEvent('download', SLOW),
      page
        .getByRole('table', { name: nl.split.table.label })
        .locator('button[aria-label*="ownload"]')
        .last()
        .click(),
    ]);
    await expectUnlocked(readFileSync((await download.path())!), ['Pagina 2']);
  });

  test('Bewerken', async ({ page }) => {
    await openPdf(page, '/#/edit', await pdf('rapport.pdf'), { lang: 'nl' });
    await expectUnlocked(await unlockAndSave(page, saveButton(page)), ['Pagina 1', 'Pagina 2']);
  });

  test('Redigeren: het vak wordt zwart en de tekst eronder is weg', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Slepen met de muis; op een telefoon dekt redact.spec.ts het tekenen');
    await openRedactWith(page, (await pdf('rapport.pdf')).buffer);
    await page.getByRole('button', { name: nl.redact.redact, exact: true }).click();
    await drag(page, [50, 50], [250, 110]);
    await expectUnlocked(await unlockAndSave(page, saveButton(page)), ['', 'Pagina 2']);
  });

  test('Slim hernoemen: een brief en een losse PDF samenvoegen', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Geavanceerd is er alleen op de computer');
    const m = nl.rename.merge;
    await openPage(page, '/#/advanced/rename', { lang: 'nl' });
    await page
      .locator('#rename-files')
      .setInputFiles(await pdf('brief.pdf', { pages: 1, signature: 'signed' }));
    await expect(page.locator('.rename-table tbody tr')).toHaveCount(1, SLOW);
    await page.getByRole('button', { name: nl.rename.views.merge, exact: true }).click();
    await page.locator('#rename-merge-add').setInputFiles(await pdf('260101 los.pdf'));
    await expect(page.locator('.rename-merge tbody tr')).toHaveCount(2, SLOW);

    const button = page.getByRole('button', { name: m.download, exact: true });
    await button.click();
    await expect(question(page)).toContainText('260101 los.pdf');
    await expect(question(page)).toContainText('Met een digitale handtekening:');
    await question(page).getByRole('button', { name: nl.saveDialog.cancel }).click();
    await expectUnlocked(await unlockAndSave(page, button), ['Pagina 1', 'Pagina 2', 'Pagina 1']);
  });

  test('een wachtwoord op het openen blijft geweigerd', async ({ page }) => {
    await openPage(page, '/#/pages', { lang: 'nl' });
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(await pdf('dicht.pdf', { password: 'geheim' }));
    await expect(page.getByText(/dicht\.pdf is beveiligd met een wachtwoord/)).toBeVisible(SLOW);
    await expect(saveButton(page)).toHaveCount(0);
  });

  test('Annuleren, in beide vensters: geen download en qpdf wordt niet geladen', async ({
    page,
  }) => {
    const seen = watch(page);
    await openPdf(page, '/#/pages', await pdf('rapport.pdf'), { lang: 'nl' });
    await saveButton(page).click();
    // De veilige keuze heeft de focus: Enter annuleert.
    await expect(question(page).getByRole('button', { name: nl.saveDialog.cancel })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await saveButton(page).click();
    await agree(page);
    await expect(page.getByRole('dialog').getByRole('textbox')).toBeFocused();
    await page.getByRole('dialog').getByRole('button', { name: nl.saveDialog.cancel }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Bewust een vaste wachttijd: er mag níets gebeuren, en daar is geen teken voor.
    await page.waitForTimeout(500);
    expect(seen).toEqual({ downloads: [], qpdf: 0 });
  });

  test('Stoppen tijdens het verwijderen: geen download, en daarna lukt het gewoon', async ({
    page,
  }) => {
    const seen = watch(page);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/assets/qpdf-*.wasm', async (route) => {
      await gate;
      // Na Stoppen is de worker weg en wacht er niemand meer op dit antwoord.
      await route.continue().catch(() => undefined);
    });
    await openPdf(page, '/#/pages', await pdf('rapport.pdf'), { lang: 'nl' });
    await saveButton(page).click();
    await agree(page);
    await confirmName(page);
    await expect.poll(() => seen.qpdf).toBe(1);
    await page.getByRole('button', { name: nl.pages.stop, exact: true }).click();
    // Terwijl qpdf nog vastzit: de worker zelf is gestopt, er wordt niet op gewacht.
    await expect(page.getByText(nl.pages.stopped)).toBeVisible();
    release();
    await page.waitForTimeout(1000);
    expect(seen.downloads).toEqual([]);

    await saveButton(page).click();
    const [download] = await Promise.all([page.waitForEvent('download', SLOW), confirmName(page)]);
    await expectUnlocked(readFileSync((await download.path())!), ['Pagina 1', 'Pagina 2']);
  });

  test('lukt het verwijderen niet, dan een melding en geen download', async ({ page }) => {
    const seen = watch(page);
    await page.route('**/assets/qpdf-*.wasm', (route) => route.abort());
    await openPdf(page, '/#/pages', await pdf('rapport.pdf'), { lang: 'nl' });
    await saveButton(page).click();
    await agree(page);
    await confirmName(page);
    await expect(page.getByRole('alert')).toHaveText(nl.pages.errors.unlock, SLOW);
    expect(seen.downloads).toEqual([]);
  });

  test('werkt met de beveiligingsregels (CSP) van de echte server', async ({ page, baseURL }) => {
    test.skip(!baseURL!.includes('localhost'), 'Een echte server stuurt zijn eigen regels mee');
    // Zoals https://pdf.nondumsc.io/ ze meestuurt (22-12-2026), ook bij het script van de worker.
    const csp =
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; " +
      "img-src 'self' data: blob:; font-src 'self' data:; style-src 'self'; " +
      "connect-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'none'; " +
      "frame-ancestors 'none'";
    const refused: string[] = [];
    page.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) refused.push(message.text());
    });
    await page.route('**/*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'content-security-policy': csp },
      });
    });
    await openPdf(page, '/#/pages', await pdf('rapport.pdf'), { lang: 'nl' });
    await expectUnlocked(await unlockAndSave(page, saveButton(page)), ['Pagina 1', 'Pagina 2']);
    expect(refused).toEqual([]);
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`het venster is toegankelijk en past, ook met een lange naam (${theme})`, async ({
      page,
    }) => {
      const name = `${'Zeer_lange_bestandsnaam_zonder_spaties_'.repeat(4)}.pdf`;
      await openPage(page, '/#/pages', { lang: 'nl', theme });
      await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles(await pdf(name));
      await expect(page.getByRole('option')).toHaveCount(2, SLOW);
      await saveButton(page).click();
      await expect(question(page)).toContainText(name);
      expect(
        await question(page).evaluate((element) => element.scrollWidth - element.clientWidth),
      ).toBeLessThanOrEqual(0);
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      expect(result.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    });
  }
});

test.describe('Ondertekende PDF zonder beveiliging', () => {
  const goOn = (page: Page) =>
    warning(page).getByRole('button', { name: nl.signature.confirm }).click();

  test('waarschuwt één keer, en slaat dan gewoon op zonder qpdf', async ({ page }) => {
    const seen = watch(page);
    const file = await pdf('contract.pdf', { lock: null, signature: 'signed' });
    await openPdf(page, '/#/pages', file, { lang: 'nl' });
    await saveButton(page).click();
    await expect(warning(page)).toContainText('contract.pdf heeft een digitale handtekening.');
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    // De veilige keuze heeft de focus: Enter annuleert.
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await saveButton(page).click();
    await goOn(page);
    const [download] = await Promise.all([page.waitForEvent('download', SLOW), confirmName(page)]);
    await expectUnlocked(readFileSync((await download.path())!), ['Pagina 1', 'Pagina 2']);
    expect(seen).toEqual({ downloads: ['contract (bewerkt).pdf'], qpdf: 0 });

    await saveButton(page).click();
    await expect(page.getByRole('dialog', { name: nl.saveDialog.saveTitle })).toBeVisible();
  });

  test('een leeg veld voor een handtekening: geen waarschuwing', async ({ page }) => {
    const file = await pdf('formulier.pdf', { lock: null, signature: 'empty' });
    await openPdf(page, '/#/pages', file, { lang: 'nl' });
    await saveButton(page).click();
    await expect(page.getByRole('dialog', { name: nl.saveDialog.saveTitle })).toBeVisible();
  });

  test('Slim hernoemen: een ondertekende brief', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Geavanceerd is er alleen op de computer');
    await openPage(page, '/#/advanced/rename', { lang: 'nl' });
    await page
      .locator('#rename-files')
      .setInputFiles(await pdf('brief.pdf', { lock: null, pages: 1, signature: 'signed' }));
    await expect(page.locator('.rename-table tbody tr')).toHaveCount(1, SLOW);
    await page.getByRole('button', { name: nl.rename.views.merge, exact: true }).click();
    await expect(page.locator('.rename-merge tbody tr')).toHaveCount(1, SLOW);
    await page.getByRole('button', { name: nl.rename.merge.download, exact: true }).click();
    await goOn(page);
    const [download] = await Promise.all([page.waitForEvent('download', SLOW), confirmName(page)]);
    await expectUnlocked(readFileSync((await download.path())!), ['Pagina 1']);
  });
});
