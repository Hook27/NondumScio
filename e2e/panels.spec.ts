import { expect, test, type Page } from '@playwright/test';
import { pdfFile } from './fixtures';
import { messages, openPage, SLOW } from './helpers';
import { makeOutlinePdf } from './outline-fixtures';

/**
 * Op een breed scherm schuift de pagina zelf niet: alleen het linker- en het rechtervak. Iets dat
 * in een vak zweeft (absoluut staat, zoals tekst alleen voor schermlezers) moet daarom aan dat vak
 * hangen. Hangt het aan de pagina, dan telt de browser zijn plek mee voor de hele pagina; staat
 * het onderin een lang vak, dan krijgt de pagina een lege staart onder de voettekst.
 */

const nl = messages.nl;

/** Een lage laptop: de vakken zijn hier bij elk onderdeel langer dan het venster. */
const VIEWPORT = { width: 1400, height: 600 };

const files = (page: Page) =>
  page.getByRole('list', { name: nl.merge.files }).getByRole('listitem');
const firstCanvas = (page: Page) =>
  page.getByRole('img', { name: nl.plainText.preview.canvas.replace('{n}', '1') });

async function pdfs(prefix: string, count: number, pages: number) {
  const out = [];
  for (let i = 1; i <= count; i++) out.push(await pdfFile(`${prefix}-${i}.pdf`, pages));
  return out;
}

/** Een PNG van een tekstpagina, hier in de browser getekend. */
async function png(page: Page, name: string, width: number, height: number) {
  const base64 = await page.evaluate(
    ({ width, height }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const x = canvas.getContext('2d')!;
      x.fillStyle = '#ffffff';
      x.fillRect(0, 0, width, height);
      x.fillStyle = '#222222';
      for (let y = 40; y < height - 40; y += 40) x.fillRect(40, y, width - 80, 16);
      return canvas.toDataURL('image/png').split(',')[1]!;
    },
    { width, height },
  );
  return { name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}

/** Opent een taak met twee PDF's (de gedeelde bestandslijst links). */
async function task(page: Page, path: string, before?: (page: Page) => Promise<void>) {
  await openPage(page, path, { lang: 'nl' });
  if (before) await before(page);
  await page.locator('#pdf-file').setInputFiles(await pdfs('rapport', 2, 6));
  await expect(files(page)).toHaveCount(2, SLOW);
}

async function rename(page: Page, view?: string) {
  await openPage(page, '/#/advanced/rename', { lang: 'nl' });
  await page.locator('#rename-files').setInputFiles(await pdfs('scan', 8, 2));
  await expect(page.locator('.rename-table tbody tr')).toHaveCount(8, SLOW);
  if (view) await page.getByRole('button', { name: view, exact: true }).click();
}

const TOOLS: { name: string; open: (page: Page) => Promise<void> }[] = [
  { name: 'Samenvoegen', open: (page) => task(page, '/#/merge') },
  { name: 'Splitsen', open: (page) => task(page, '/#/split') },
  {
    name: 'Splitsen op bladwijzers',
    open: async (page) => {
      await openPage(page, '/#/split', { lang: 'nl' });
      const outline = Array.from({ length: 12 }, (_, i) => ({
        title: `Hoofdstuk ${i + 1}`,
        page: i,
      }));
      await page.locator('#pdf-file').setInputFiles({
        name: 'rapport.pdf',
        mimeType: 'application/pdf',
        buffer: await makeOutlinePdf(outline, 12),
      });
      await expect(page.getByRole('table', { name: nl.split.table.label })).toBeVisible(SLOW);
      await page.getByLabel(nl.split.bookmarks).check();
    },
  },
  { name: 'Pagina’s', open: (page) => task(page, '/#/pages') },
  { name: 'Bewerken', open: (page) => task(page, '/#/edit') },
  {
    name: 'Omzetten: PDF naar afbeeldingen',
    open: (page) =>
      task(page, '/#/convert', (p) => p.getByRole('button', { name: nl.convert.toImages }).click()),
  },
  {
    name: 'Omzetten: afbeeldingen naar PDF',
    open: async (page) => {
      await openPage(page, '/#/convert', { lang: 'nl' });
      await page.getByRole('button', { name: nl.convert.toPdf }).click();
      const images = [];
      for (let i = 1; i <= 6; i++) images.push(await png(page, `foto-${i}.png`, 800, 1100));
      await page.locator('#images-file').setInputFiles(images);
      await expect(
        page.getByRole('list', { name: nl.convert.listLabel }).getByRole('listitem'),
      ).toHaveCount(6, SLOW);
    },
  },
  {
    name: 'Redigeren',
    open: async (page) => {
      await openPage(page, '/#/redact', { lang: 'nl' });
      await page.locator('#pdf-file').setInputFiles(await pdfFile('rapport.pdf', 6));
      await expect(page.locator('.annotate-page').first()).toHaveAttribute(
        'data-rendered',
        'true',
        SLOW,
      );
    },
  },
  {
    name: 'Vergelijken',
    open: async (page) => {
      await openPage(page, '/#/advanced/compare', { lang: 'nl' });
      // Verschillend lang, zodat er een tabel met verschillen komt.
      await page
        .locator('#compare-file-a')
        .setInputFiles([await pdfFile('oud.pdf', 6), await pdfFile('nieuw.pdf', 4)]);
      await expect(page.getByRole('table')).toBeVisible(SLOW);
    },
  },
  {
    name: 'Platte tekst',
    open: async (page) => {
      await openPage(page, '/#/advanced/text', { lang: 'nl' });
      await page.locator('#plaintext-file').setInputFiles(await pdfFile('rapport.pdf', 6));
      await expect(firstCanvas(page)).toBeVisible(SLOW);
    },
  },
  { name: 'Hernoemen', open: (page) => rename(page) },
  { name: 'Hernoemen: samenvoegen', open: (page) => rename(page, nl.rename.views.merge) },
  { name: 'Hernoemen: database', open: (page) => rename(page, nl.rename.views.database) },
  {
    name: 'Archief / Triage',
    open: async (page) => {
      await openPage(page, '/#/advanced/triage', { lang: 'nl' });
      await page.locator('#triage-files').setInputFiles(await pdfs('brief', 12, 1));
      await expect(firstCanvas(page)).toBeVisible(SLOW);
    },
  },
  {
    name: 'Webpagina knippen',
    open: async (page) => {
      await openPage(page, '/#/advanced/clip', { lang: 'nl' });
      await page.locator('#clip-file').setInputFiles(await png(page, 'pagina.png', 1200, 5000));
      await expect(page.getByTestId('clip-status')).toHaveText(
        nl.clip.msg.loaded.replace('{w}', '1200').replace('{h}', '5000'),
        SLOW,
      );
    },
  },
];

/**
 * Hoeveel de pagina zelf kan schuiven, met beide vakken bovenaan en helemaal onderaan; en wat er in
 * een vak zweeft maar aan iets buiten dat vak hangt.
 */
function inspect(page: Page) {
  return page.evaluate(async () => {
    const root = document.documentElement;
    const panels = [
      ...document.querySelectorAll<HTMLElement>('.workspace__tools, .workspace__view'),
    ];
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const extra: number[] = [];
    for (const end of [false, true]) {
      for (const panel of panels) panel.scrollTop = end ? panel.scrollHeight : 0;
      await frame();
      extra.push(root.scrollHeight - root.clientHeight);
    }
    const loose: string[] = [];
    for (const panel of panels) {
      for (const element of panel.querySelectorAll('*')) {
        if (!(element instanceof HTMLElement)) continue;
        if (getComputedStyle(element).position !== 'absolute') continue;
        if (element.getClientRects().length === 0) continue;
        const holder = element.offsetParent;
        if (holder && panel.contains(holder)) continue;
        const text = (element.textContent ?? '').trim().slice(0, 40);
        loose.push(`${element.tagName.toLowerCase()}.${element.className} "${text}"`);
      }
    }
    const overflowing = panels.filter((panel) => panel.scrollHeight > panel.clientHeight).length;
    return { panels: panels.length, overflowing, extra, loose };
  });
}

test.describe('elk vak is het kader voor wat erin zweeft', () => {
  test.skip(({ isMobile }) => isMobile, 'Op een telefoon schuift de pagina zelf wel');

  for (const tool of TOOLS) {
    test(`${tool.name}: de pagina zelf schuift niet`, async ({ page }) => {
      await page.setViewportSize(VIEWPORT);
      await tool.open(page);
      const result = await inspect(page);
      expect(result.panels).toBe(2);
      // Minstens één vak is langer dan het venster en schuift zelf; anders toetst dit weinig.
      expect(result.overflowing).toBeGreaterThan(0);
      expect(result.loose, 'zwevend, maar niet aan het vak').toEqual([]);
      expect(result.extra, 'wat de pagina zelf kan schuiven (vakken boven, onder)').toEqual([0, 0]);
    });
  }
});
