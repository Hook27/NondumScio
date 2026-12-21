import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { format } from '../src/i18n/format';
import { pdfFile } from './fixtures';
import { downloadVia, messages, openPage, touchDrag } from './helpers';

const nl = messages.nl;

/** De pagina's uit `pdfFile` zijn A4: 595 × 842 punten. */
const PAGE_WIDTH = 595;

const pages = (page: Page) => page.locator('.annotate-page');
const annotations = (page: Page) => page.locator('[data-annotation]');

async function openEdit(page: Page, pageCount = 1, theme: 'light' | 'dark' = 'light') {
  await openPage(page, '/#/edit', { lang: 'nl', theme });
  await page.locator('#pdf-file').setInputFiles(await pdfFile('rapport.pdf', pageCount));
  await expect(pages(page).first()).toHaveAttribute('data-rendered', 'true', { timeout: 15_000 });
}

/** Het scherm als punten op de pagina: waar op het scherm staat punt (x, y) van pagina `index`? */
async function pointOn(page: Page, index: number, x: number, y: number) {
  const box = (await pages(page).nth(index).boundingBox())!;
  const scale = box.width / PAGE_WIDTH;
  return { x: box.x + x * scale, y: box.y + y * scale };
}

async function chooseTool(page: Page, name: string) {
  await page
    .getByRole('toolbar', { name: nl.edit.toolbar })
    .getByRole('button', { name, exact: true })
    .click();
}

/** Sleept met de muis van de ene plek naar de andere (in punten op de pagina). */
async function drag(page: Page, from: [number, number], to: [number, number], pageIndex = 0) {
  // Een pagina verderop eerst bovenaan in beeld zetten.
  if (pageIndex > 0) {
    await pages(page)
      .nth(pageIndex)
      .evaluate((element) => element.scrollIntoView({ block: 'start' }));
  }
  const a = await pointOn(page, pageIndex, ...from);
  const b = await pointOn(page, pageIndex, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}

async function typeText(page: Page, at: [number, number], text: string, pageIndex = 0) {
  await chooseTool(page, nl.edit.text);
  const point = await pointOn(page, pageIndex, ...at);
  await page.mouse.click(point.x, point.y);
  await page.keyboard.type(text);
  // Escape sluit het tekstveld af.
  await page.keyboard.press('Escape');
}

/** Rendert een PDF van één pagina op 72 dpi met de omzetter van de app zelf, en geeft de PNG. */
async function renderToPng(page: Page, pdf: Buffer): Promise<Buffer> {
  await openPage(page, '/#/convert', { lang: 'nl' });
  await page.getByRole('button', { name: nl.convert.toImages }).click();
  await page.locator('#pdf-file').setInputFiles({
    name: 'resultaat.pdf',
    mimeType: 'application/pdf',
    buffer: pdf,
  });
  await page.getByLabel(nl.convert.dpi72).check();
  const download = await downloadVia(
    page,
    page.getByRole('button', { name: nl.convert.downloadOne }),
  );
  return readFileSync((await download.path())!);
}

type Probe = {
  /** Punten waarvan we de kleur willen weten. */
  points?: [number, number][];
  /** Vakken waarin we donkere beeldpunten tellen. */
  dark?: { x: number; y: number; width: number; height: number }[];
};

/** Leest uit een PNG de kleur van punten en het aantal donkere beeldpunten in vakken. */
async function probe(page: Page, png: Buffer, { points = [], dark = [] }: Probe) {
  return page.evaluate(
    async ({ base64, points, dark }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return {
        size: { width: image.width, height: image.height },
        colors: points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3)),
        dark: dark.map((box) => {
          const { data } = context.getImageData(box.x, box.y, box.width, box.height);
          let count = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i]! < 90 && data[i + 1]! < 90 && data[i + 2]! < 110) count += 1;
          }
          return count;
        }),
      };
    },
    { base64: png.toString('base64'), points, dark },
  );
}

/** De achtergrond van de testpagina binnen het blauwe vlak: (217, 230, 255). */
const BACKGROUND = [217, 230, 255];
const distance = (a: number[], b: number[]) =>
  a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0);

test.describe('annotaties: de weergave en het maken', () => {
  test('toont de pagina’s groot, en zoomen verandert de breedte', async ({ page }) => {
    await openEdit(page, 2);
    await expect(pages(page)).toHaveCount(2);
    const before = (await pages(page).first().boundingBox())!;
    expect(before.width).toBeGreaterThan(300);

    // De zoombalk staat boven de pagina's, in de groep Zoom.
    const toolbar = page.getByRole('group', { name: nl.pageBar.zoom });
    const percent = async () =>
      parseInt((await toolbar.locator('.zoom-bar__value').textContent())!, 10);
    // Passend: het percentage is dat van de echte maat (een A4 is 595 punten, 96/72 per punt).
    expect(await percent()).toBe(Math.round((before.width / ((595 * 96) / 72)) * 100));
    await toolbar.getByRole('button', { name: nl.pageBar.zoomIn }).click();
    await toolbar.getByRole('button', { name: nl.pageBar.zoomIn }).click();
    // Een vaste stap: de pagina is precies zo breed als dat percentage van de echte maat.
    const step = await percent();
    expect(step).toBeGreaterThan(Math.round((before.width / ((595 * 96) / 72)) * 100));
    const bigger = (await pages(page).first().boundingBox())!;
    expect(bigger.width).toBeCloseTo((595 * 96 * step) / 72 / 100, 0);
    await expect(pages(page).first()).toHaveAttribute('data-rendered', 'true');

    await toolbar.getByRole('button', { name: nl.pageBar.fitWidth }).click();
    const back = (await pages(page).first().boundingBox())!;
    expect(back.width).toBeCloseTo(before.width, 0);
    // Kleiner dan passend: het overzicht (twee naast elkaar).
    await toolbar.getByRole('button', { name: nl.pageBar.zoomOut }).click();
    expect((await pages(page).first().boundingBox())!.width).toBeLessThan(before.width / 2);
  });

  test('bladeren boven de pagina’s: de balk blijft staan en volgt het schuiven', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Op een telefoon schuift de hele pagina; de balk staat dan bovenaan');
    await openEdit(page, 4);
    const nav = page.getByRole('group', { name: nl.pageBar.nav });
    const position = nav.locator('.page-nav__page');
    await expect(position).toHaveText(format(nl.pageBar.page, { n: 1, total: 4 }));
    // Volgende: pagina 2 komt net onder de balk uit, niet erachter.
    await nav.getByRole('button', { name: nl.pageBar.next }).click();
    await expect(position).toHaveText(format(nl.pageBar.page, { n: 2, total: 4 }));
    const bar = (await page.locator('.annotate__top').boundingBox())!;
    const second = (await pages(page).nth(1).boundingBox())!;
    expect(second.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    expect(second.y).toBeLessThan(bar.y + bar.height + 80);
    // Zelf schuiven: de balk blijft bovenaan en toont de pagina die daar in beeld is.
    const view = page.locator('.workspace__view');
    await pages(page)
      .nth(3)
      .evaluate((element) => element.closest('li')!.scrollIntoView());
    await expect(position).toHaveText(format(nl.pageBar.page, { n: 4, total: 4 }));
    const top = (await view.boundingBox())!.y;
    expect((await page.locator('.annotate__top').boundingBox())!.y).toBeLessThan(top + 10);
    await view.evaluate((element) => element.scrollTo(0, 0));
    await expect(position).toHaveText(format(nl.pageBar.page, { n: 1, total: 4 }));
  });

  test('uitzoomen geeft een overzicht: 2, 3 of 4 pagina’s naast elkaar', async ({ page }) => {
    await openEdit(page, 4);
    const toolbar = page.getByRole('group', { name: nl.pageBar.zoom });
    const row = async () => {
      const boxes = await pages(page).evaluateAll((els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().top + window.scrollY)),
      );
      return boxes.filter((top) => top === boxes[0]).length;
    };
    expect(await row()).toBe(1);
    // Eén stap kleiner dan passend is al het overzicht.
    for (const columns of [2, 3, 4]) {
      await toolbar.getByRole('button', { name: nl.pageBar.zoomOut }).click();
      await expect.poll(row).toBe(columns);
    }
    await expect(toolbar.getByRole('button', { name: nl.pageBar.zoomOut })).toBeDisabled();
    // Het overzicht blijft binnen het vak.
    const view = (await page.locator('.annotate-pages').boundingBox())!;
    const last = (await pages(page).last().boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(view.x + view.width + 1);
  });

  test('de bestandslijst en de kop rechts zijn zoals bij Samenvoegen', async ({ page }) => {
    await openPage(page, '/#/edit', { lang: 'nl' });
    await page
      .locator('#pdf-file')
      .setInputFiles([await pdfFile('een.pdf', 2), await pdfFile('twee.pdf', 1)]);
    const list = page.getByRole('list', { name: nl.merge.files });
    await expect(list.getByRole('listitem')).toHaveCount(2, { timeout: 15_000 });
    await expect(list.locator('.drag-handle')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: nl.merge.result })).toBeVisible();
    await expect(pages(page)).toHaveCount(3);

    // Volgorde en weghalen werken hier ook, en alles samen is één ongedaan-maken-reeks.
    await page.getByRole('button', { name: 'twee.pdf omhoog' }).click();
    await expect(list.locator('.merge-list__name')).toHaveText(['twee.pdf', 'een.pdf']);
    await page.keyboard.press('r');
    await pages(page).first().focus();
    await page.keyboard.press('Enter');
    await expect(annotations(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'een.pdf weghalen' }).click();
    await expect(pages(page)).toHaveCount(1);

    const undo = page.getByRole('button', { name: nl.pages.undo });
    await undo.click();
    await expect(pages(page)).toHaveCount(3);
    await undo.click();
    await expect(annotations(page)).toHaveCount(0);
    await undo.click();
    await expect(list.locator('.merge-list__name')).toHaveText(['een.pdf', 'twee.pdf']);
    await expect(undo).toBeDisabled();
  });

  test('tekst plaatsen, aanpassen en weghalen', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Precies klikken op de pagina: desktop (op een telefoon: aparte test)');
    await openEdit(page);
    await typeText(page, [100, 100], 'Hallo wereld');
    await expect(annotations(page)).toHaveCount(1);
    await expect(annotations(page).first()).toHaveAccessibleName('Tekst: Hallo wereld');
    await expect(page.getByText('1 annotatie')).toBeVisible();

    // Dubbelklikken (of Enter) brengt hem weer in het tekstveld.
    await chooseTool(page, nl.edit.select);
    await annotations(page).first().focus();
    await page.keyboard.press('Enter');
    const field = page.getByRole('textbox', { name: nl.edit.textLabel });
    await expect(field).toBeFocused();
    await field.fill('Gedag');
    await page.keyboard.press('Escape');
    await expect(annotations(page).first()).toHaveAccessibleName('Tekst: Gedag');

    // Leeg maken haalt hem weg.
    await annotations(page).first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('textbox', { name: nl.edit.textLabel }).fill('');
    await page.keyboard.press('Escape');
    await expect(annotations(page)).toHaveCount(0);
  });

  test('markeren, rechthoek en lijn teken je door te slepen; een klik zonder slepen doet niets', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page);
    await chooseTool(page, nl.edit.highlight);
    await drag(page, [100, 150], [300, 190]);
    await chooseTool(page, nl.edit.rect);
    await drag(page, [320, 100], [500, 180]);
    await chooseTool(page, nl.edit.line);
    await drag(page, [100, 230], [500, 260]);
    await expect(annotations(page)).toHaveCount(3);
    await expect(annotations(page).nth(0)).toHaveAccessibleName(nl.edit.highlightOf);
    await expect(annotations(page).nth(1)).toHaveAccessibleName(nl.edit.rectOf);
    await expect(annotations(page).nth(2)).toHaveAccessibleName(nl.edit.lineOf);

    // Een klik is geen tekening.
    const point = await pointOn(page, 0, 400, 300);
    await page.mouse.click(point.x, point.y);
    await expect(annotations(page)).toHaveCount(3);
  });

  test('ongedaan maken en opnieuw, ook met Ctrl+Z', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page);
    const undo = page.getByRole('button', { name: nl.pages.undo });
    const redo = page.getByRole('button', { name: nl.pages.redo });
    await expect(undo).toBeDisabled();
    await chooseTool(page, nl.edit.rect);
    await drag(page, [100, 100], [200, 160]);
    await drag(page, [250, 100], [350, 160]);
    await expect(annotations(page)).toHaveCount(2);

    await undo.click();
    await expect(annotations(page)).toHaveCount(1);
    await page.keyboard.press('Control+z');
    await expect(annotations(page)).toHaveCount(0);
    await expect(undo).toBeDisabled();
    await redo.click();
    await page.keyboard.press('Control+y');
    await expect(annotations(page)).toHaveCount(2);
    await expect(redo).toBeDisabled();
  });

  test('selecteren, verplaatsen, vergroten en verwijderen', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page);
    await chooseTool(page, nl.edit.rect);
    await drag(page, [100, 100], [200, 160]);
    await chooseTool(page, nl.edit.select);

    const shape = annotations(page).first();
    const before = (await shape.locator('rect').first().boundingBox())!;
    // Verplaatsen: aan het midden pakken en 50 punten naar rechts en 30 omlaag.
    await drag(page, [150, 130], [200, 160]);
    const after = (await shape.locator('rect').first().boundingBox())!;
    const scale = (await pages(page).first().boundingBox())!.width / PAGE_WIDTH;
    expect(after.x - before.x).toBeCloseTo(50 * scale, 0);
    expect(after.y - before.y).toBeCloseTo(30 * scale, 0);

    // Vergroten: het greepje rechtsonder 40 punten verder.
    const handle = page.locator('[data-handle="se"]');
    await expect(handle).toBeVisible();
    const grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 + 40 * scale, grip.y + grip.height / 2, {
      steps: 6,
    });
    await page.mouse.up();
    const grown = (await shape.locator('rect').first().boundingBox())!;
    expect(grown.width - after.width).toBeCloseTo(40 * scale, 0);
    expect(grown.height).toBeCloseTo(after.height, 0);

    // Ongedaan maken: eerst de grootte, dan de plek.
    await page.getByRole('button', { name: nl.pages.undo }).click();
    expect((await shape.locator('rect').first().boundingBox())!.width).toBeCloseTo(after.width, 0);

    // Verwijderen met de knop en met Delete.
    await page.getByRole('button', { name: nl.edit.remove }).click();
    await expect(annotations(page)).toHaveCount(0);
    await page.getByRole('button', { name: nl.pages.undo }).click();
    await expect(annotations(page)).toHaveCount(1);
    await annotations(page).first().focus();
    await page.keyboard.press('Delete');
    await expect(annotations(page)).toHaveCount(0);
  });

  test('met het toetsenbord: gereedschap kiezen, plaatsen met Enter, verschuiven en verwijderen', async ({
    page,
  }) => {
    await openEdit(page);
    await page.keyboard.press('r');
    await expect(page.getByRole('button', { name: nl.edit.rect, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await pages(page).first().focus();
    await page.keyboard.press('Enter');
    await expect(annotations(page)).toHaveCount(1);

    const shape = annotations(page).first();
    await shape.focus();
    const before = (await shape.locator('rect').first().boundingBox())!;
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    const after = (await shape.locator('rect').first().boundingBox())!;
    expect(after.x).toBeGreaterThan(before.x);
    expect(after.y).toBeGreaterThan(before.y + 5);
    // Alle pijltjes achter elkaar zijn één stap om ongedaan te maken.
    await page.getByRole('button', { name: nl.pages.undo }).click();
    expect((await shape.locator('rect').first().boundingBox())!.x).toBeCloseTo(before.x, 0);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: nl.edit.select, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await shape.focus();
    await page.keyboard.press('Backspace');
    await expect(annotations(page)).toHaveCount(0);
  });

  test('kleur, lettergrootte en dikte horen bij het gereedschap en bij wat geselecteerd is', async ({
    page,
  }) => {
    await openEdit(page);
    await page.keyboard.press('r');
    await pages(page).first().focus();
    await page.keyboard.press('Enter');
    const shape = annotations(page).first();
    await expect(page.getByRole('button', { name: nl.edit.colors.red })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: nl.edit.colors.blue }).click();
    await expect(shape.locator('rect').first()).toHaveAttribute('stroke', '#2c56c9');
    const widthOf = async () =>
      Number(await shape.locator('rect').first().getAttribute('stroke-width'));
    const thin = await widthOf();
    await page.getByLabel(nl.edit.strokeWidth).selectOption('6');
    // 6 punten is drie keer zo dik als de standaard van 2, hoe groot de pagina ook is.
    expect((await widthOf()) / thin).toBeCloseTo(3, 1);

    // Het volgende vak krijgt de gekozen kleur al.
    await page.keyboard.press('Escape');
    await page.keyboard.press('r');
    await pages(page).first().focus();
    await page.keyboard.press('Enter');
    await expect(annotations(page).nth(1).locator('rect').first()).toHaveAttribute(
      'stroke',
      '#2c56c9',
    );

    // Tekst: de lettergrootte.
    await page.keyboard.press('Escape');
    await page.keyboard.press('t');
    await expect(page.getByLabel(nl.edit.textSize)).toBeVisible();
    await expect(page.getByLabel(nl.edit.strokeWidth)).toHaveCount(0);
  });

  test('meldt tekens die niet getekend kunnen worden', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Precies klikken op de pagina: desktop');
    await openEdit(page);
    await typeText(page, [100, 100], 'prijs 5 € en α');
    await expect(
      page.getByRole('status').filter({ hasText: 'worden een vraagteken: α' }),
    ).toBeVisible();
  });
});

test.describe('annotaties: het resultaat in de PDF', () => {
  async function download(page: Page) {
    const file = await downloadVia(page, page.getByRole('button', { name: nl.pages.save }));
    return readFileSync((await file.path())!);
  }

  test('tekst, markering, rechthoek en lijn staan echt in de PDF, op de plek van het scherm', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page);
    await typeText(page, [100, 100], 'Hallo wereld');
    await chooseTool(page, nl.edit.highlight);
    await drag(page, [100, 150], [300, 190]);
    await chooseTool(page, nl.edit.rect);
    await page.getByLabel(nl.edit.strokeWidth).selectOption('4');
    await drag(page, [320, 100], [500, 180]);
    await chooseTool(page, nl.edit.line);
    await drag(page, [100, 230], [500, 260]);
    await expect(annotations(page)).toHaveCount(4);

    const result = await download(page);
    // Eerst: er is echt iets in de PDF veranderd, en het is nog steeds één pagina.
    expect((await PDFDocument.load(result)).getPageCount()).toBe(1);

    const png = await renderToPng(page, result);
    const seen = await probe(page, png, {
      points: [
        [200, 170], // midden van de markering
        [320, 140], // de linkerrand van de rechthoek
        [300, 245], // midden van de lijn
        [400, 140], // binnen de rechthoek: leeg
        [200, 280], // onder de lijn: leeg
      ],
      dark: [{ x: 100, y: 88, width: 110, height: 30 }],
    });
    expect(seen.size).toEqual({ width: 595, height: 842 });
    const [highlight, border, line, inside, empty] = seen.colors as [
      number[],
      number[],
      number[],
      number[],
      number[],
    ];
    // Een gele markering over lichtblauw: minder blauw, nog steeds licht.
    expect(highlight![2]).toBeLessThan(200);
    expect(highlight![0]).toBeGreaterThan(200);
    // De rand en de lijn zijn rood (duidelijk anders dan de achtergrond, met veel rood).
    expect(distance(border!, BACKGROUND)).toBeGreaterThan(60);
    expect(border![0]!).toBeGreaterThan(border![2]!);
    expect(distance(line!, BACKGROUND)).toBeGreaterThan(40);
    expect(line![0]!).toBeGreaterThan(line![2]!);
    // Een rechthoek is alleen een rand: binnenin blijft de achtergrond.
    expect(distance(inside!, BACKGROUND)).toBeLessThan(20);
    expect(distance(empty!, BACKGROUND)).toBeLessThan(20);
    // En de tekst staat waar hij hoort: veel donkere beeldpunten in het tekstgebied.
    expect(seen.dark[0]).toBeGreaterThan(30);
  });

  test('bij een in het bestand gedraaide pagina staan de annotaties ook op de plek van het scherm', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    // Een pagina van 600 × 800 met /Rotate 90, en rechtsboven (zoals je hem ziet) een rood blok.
    const doc = await PDFDocument.create();
    const rotated = doc.addPage([600, 800]);
    rotated.setRotation(degrees(90));
    rotated.drawRectangle({ x: 0, y: 0, width: 800, height: 800, color: rgb(0.85, 0.9, 1) });
    rotated.drawRectangle({ x: 20, y: 20, width: 80, height: 80, color: rgb(0.8, 0, 0) });
    await openPage(page, '/#/edit', { lang: 'nl' });
    await page.locator('#pdf-file').setInputFiles({
      name: 'gedraaid.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(await doc.save()),
    });
    await expect(pages(page).first()).toHaveAttribute('data-rendered', 'true', { timeout: 15_000 });

    // Op het scherm is de pagina 800 breed en 600 hoog. Markeer iets linksboven in beeld.
    const box = (await pages(page).first().boundingBox())!;
    const scale = box.width / 800;
    await chooseTool(page, nl.edit.highlight);
    const from = { x: box.x + 200 * scale, y: box.y + 100 * scale };
    const to = { x: box.x + 400 * scale, y: box.y + 160 * scale };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    await expect(annotations(page)).toHaveCount(1);

    const png = await renderToPng(page, await download(page));
    const seen = await probe(page, png, {
      points: [
        [300, 130],
        [300, 300],
        [100, 100],
      ],
    });
    expect(seen.size).toEqual({ width: 800, height: 600 });
    // De markering (geel over lichtblauw) staat op dezelfde plek als op het scherm.
    const [marked, plain] = seen.colors as [number[], number[], number[]];
    expect(marked![2]).toBeLessThan(200);
    expect(distance(plain!, BACKGROUND)).toBeLessThan(20);
  });

  test('draai je de pagina bij Pagina’s, dan draaien de annotaties mee', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page);
    await chooseTool(page, nl.edit.highlight);
    await drag(page, [100, 150], [300, 190]);
    await expect(annotations(page)).toHaveCount(1);

    // Naar Pagina's (het document blijft open), een kwartslag rechtsom, en daar downloaden.
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.pages.title }).click();
    await page.getByRole('option').first().click();
    await page.getByRole('button', { name: nl.pages.rotateRight }).click();
    const file = await downloadVia(page, page.getByRole('button', { name: nl.pages.save }));
    const png = await renderToPng(page, readFileSync((await file.path())!));

    // Het midden van de markering was (200, 170). Een kwartslag rechtsom: (842 − 170, 200).
    const seen = await probe(page, png, {
      points: [
        [842 - 170, 200],
        [200, 170],
      ],
    });
    expect(seen.size).toEqual({ width: 842, height: 595 });
    const [marked, elsewhere] = seen.colors as [number[], number[]];
    expect(marked![2]).toBeLessThan(200);
    expect(distance(elsewhere!, BACKGROUND)).toBeLessThan(60);
  });

  test('annotaties gaan mee bij Samenvoegen en Splitsen', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page, 2);
    await chooseTool(page, nl.edit.highlight);
    await drag(page, [100, 150], [300, 190], 1);
    await expect(annotations(page)).toHaveCount(1);

    /** Hoe veel er op een pagina getekend wordt: de grootte van zijn inhoud. */
    const contentSize = async (bytes: Buffer, index: number) =>
      (await PDFDocument.load(bytes)).getPage(index).node.Contents()?.toString().length;

    // Bij Samenvoegen downloaden: alleen pagina 2 heeft de markering.
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.merge.title }).click();
    const merged = await downloadVia(page, page.getByRole('button', { name: nl.merge.download }));
    const result = readFileSync((await merged.path())!);
    expect((await PDFDocument.load(result)).getPageCount()).toBe(2);
    expect(await contentSize(result, 1)).not.toBe(await contentSize(result, 0));

    // Bij Splitsen (per pagina): deel 2 heeft de markering, deel 1 niet.
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.split.title }).click();
    // Een los deel gaat meteen, onder de naam uit de tabel (geen naamvenster).
    const part = async (n: number) => {
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: `Deel ${n} downloaden` }).click(),
      ]);
      return readFileSync((await file.path())!);
    };
    const [one, two] = [await part(1), await part(2)];
    expect(await contentSize(two, 0)).not.toBe(await contentSize(one, 0));
  });

  test('een weggehaalde pagina neemt zijn annotaties niet mee', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page, 2);
    await chooseTool(page, nl.edit.highlight);
    await drag(page, [100, 150], [300, 190], 1);
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.pages.title }).click();
    await page.getByRole('option').nth(1).click();
    await page.getByRole('button', { name: nl.pages.remove }).click();
    const file = await downloadVia(page, page.getByRole('button', { name: nl.pages.save }));
    const result = readFileSync((await file.path())!);
    const doc = await PDFDocument.load(result);
    expect(doc.getPageCount()).toBe(1);
    // Terug bij Bewerken staat de annotatie er niet meer (de pagina is weg), en ongedaan maken
    // bij Pagina's brengt pagina én annotatie terug.
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.edit.title }).click();
    await expect(annotations(page)).toHaveCount(0);
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.pages.title }).click();
    await page.getByRole('button', { name: nl.pages.undo }).click();
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.edit.title }).click();
    await expect(annotations(page)).toHaveCount(1);
  });
});

test.describe('annotaties: andere taken', () => {
  test('Omzetten meldt dat annotaties niet in de afbeeldingen komen', async ({ page }) => {
    await openEdit(page);
    await page.keyboard.press('r');
    await pages(page).first().focus();
    await page.keyboard.press('Enter');
    await expect(annotations(page)).toHaveCount(1);
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.convert.title }).click();
    // Er staat al een PDF open: Omzetten begint bij "PDF naar afbeeldingen".
    await expect(page.getByText(nl.convert.noAnnotations)).toBeVisible();
  });

  test('Pagina’s toont annotaties als niet gedownload, tot je downloadt', async ({ page }) => {
    await openEdit(page);
    await page.keyboard.press('h');
    await pages(page).first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.pages.title }).click();
    await expect(page.getByText(nl.pages.unsaved)).toBeVisible();
    const file = await downloadVia(page, page.getByRole('button', { name: nl.pages.save }));
    expect((await file.path())!).toBeTruthy();
    await expect(page.getByText(nl.pages.unsaved)).toBeHidden();
  });
});

test.describe('annotaties: vrije pen', () => {
  /**
   * Een streep met de muis langs de punten (in punten op de pagina), met tussenstappen zoals bij
   * een echte hand.
   */
  async function scribble(page: Page, points: [number, number][], steps = 12) {
    const [first, ...rest] = points;
    const start = await pointOn(page, 0, ...first!);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const point of rest) {
      const to = await pointOn(page, 0, ...point);
      await page.mouse.move(to.x, to.y, { steps });
    }
    await page.mouse.up();
  }

  async function download(page: Page) {
    const file = await downloadVia(page, page.getByRole('button', { name: nl.pages.save }));
    return readFileSync((await file.path())!);
  }

  test('met de pen teken je uit de vrije hand; een klik tekent niets; Ctrl+Z haalt de hele streep weg', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop (op een telefoon: aparte test)');
    await openEdit(page);
    await chooseTool(page, nl.edit.pen);
    await scribble(page, [
      [100, 150],
      [160, 220],
      [220, 140],
      [300, 230],
    ]);
    await expect(annotations(page)).toHaveCount(1);
    await expect(annotations(page).first()).toHaveAccessibleName(nl.edit.penOf);
    // Een vloeiende lijn: bochten, geen rechte stukken.
    const d = await annotations(page).first().locator('path').nth(1).getAttribute('d');
    expect(d!.split('C').length - 1).toBeGreaterThan(2);

    // Een klik is geen tekening.
    const point = await pointOn(page, 0, 400, 400);
    await page.mouse.click(point.x, point.y);
    await expect(annotations(page)).toHaveCount(1);

    await page.keyboard.press('Control+z');
    await expect(annotations(page)).toHaveCount(0);
    await page.keyboard.press('Control+y');
    await expect(annotations(page)).toHaveCount(1);
  });

  test('een streep vergroot je met de greepjes: de hoeken houden de verhouding, de zijkanten rekken', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page);
    await chooseTool(page, nl.edit.pen);
    await scribble(page, [
      [100, 150],
      [160, 220],
      [220, 140],
      [300, 230],
    ]);
    await expect(page.locator('[data-handle]')).toHaveCount(8);
    const stroke = annotations(page).first().locator('path').nth(1);
    // Het kader om de punten: de linkerbovenhoek blijft staan bij het greepje rechtsonder. (De lijn
    // zelf raakt het hoogste punt niet altijd, dus zijn bovenkant schuift een fractie mee.)
    const frame = annotations(page).first().locator('.annotate-shape__outline');
    const before = (await stroke.boundingBox())!;
    const frameBefore = (await frame.boundingBox())!;
    /** Een greepje met de muis over (dx, dy) beeldpunten verslepen. */
    const pull = async (name: string, dx: number, dy: number) => {
      const grip = (await page.locator(`[data-handle="${name}"]`).boundingBox())!;
      const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
      await page.mouse.up();
    };

    // Rechtsonder: vooral naar rechts, toch groeit de hoogte even hard mee.
    await pull('se', 80, 10);
    const corner = (await stroke.boundingBox())!;
    const factor = corner.width / before.width;
    expect(factor).toBeGreaterThan(1.3);
    expect(corner.height / before.height).toBeCloseTo(factor, 1);
    const frameAfter = (await frame.boundingBox())!;
    expect(frameAfter.x).toBeCloseTo(frameBefore.x, 0);
    expect(frameAfter.y).toBeCloseTo(frameBefore.y, 0);

    // Rechts: alleen breder.
    await pull('e', 40, 30);
    const side = (await stroke.boundingBox())!;
    expect(side.width).toBeGreaterThan(corner.width + 30);
    expect(side.height).toBeCloseTo(corner.height, 0);

    // Elke sleepbeweging is één stap.
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await stroke.boundingBox())!.width).toBeCloseTo(corner.width, 0);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await stroke.boundingBox())!.width).toBeCloseTo(before.width, 0);
  });

  test('een streep staat echt in de PDF, op de plek van het scherm', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page);
    await chooseTool(page, nl.edit.pen);
    await page.getByLabel(nl.edit.strokeWidth).selectOption('6');
    // Een hoek: eerst naar rechts, dan omlaag.
    await scribble(
      page,
      [
        [100, 300],
        [400, 300],
        [400, 500],
      ],
      30,
    );
    await expect(annotations(page)).toHaveCount(1);

    const result = await download(page);
    expect((await PDFDocument.load(result)).getPageCount()).toBe(1);
    const png = await renderToPng(page, result);
    const seen = await probe(page, png, {
      points: [
        [250, 300], // op het eerste stuk
        [400, 420], // op het tweede stuk
        [399, 301], // in de hoek: die blijft (bijna) scherp
        [300, 400], // binnen de hoek: leeg
        [250, 320], // onder het eerste stuk: leeg
      ],
    });
    const [first, second, corner, inside, below] = seen.colors as number[][];
    for (const [name, color] of [
      ['eerste stuk', first],
      ['tweede stuk', second],
      ['hoek', corner],
    ] as const) {
      // Rood: duidelijk anders dan de achtergrond, met veel rood.
      expect(distance(color!, BACKGROUND), name).toBeGreaterThan(60);
      expect(color![0]!, name).toBeGreaterThan(color![2]!);
    }
    expect(distance(inside!, BACKGROUND)).toBeLessThan(20);
    expect(distance(below!, BACKGROUND)).toBeLessThan(20);
  });

  /** Een stylus: neerzetten, bewegen en optillen, met de druk (0 tot 1) erbij. */
  async function stylus(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    const send = (
      type: 'mousePressed' | 'mouseMoved' | 'mouseReleased',
      x: number,
      y: number,
      force = 0,
    ) =>
      cdp.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        force,
        pointerType: 'pen',
        button: 'left',
        buttons: type === 'mouseReleased' ? 0 : 1,
        clickCount: type === 'mouseMoved' ? 0 : 1,
      });
    return {
      down: (x: number, y: number, force: number) => send('mousePressed', x, y, force),
      move: (x: number, y: number, force: number) => send('mouseMoved', x, y, force),
      up: (x: number, y: number) => send('mouseReleased', x, y),
    };
  }

  test('met een stylus wordt de streep dikker als je harder drukt, ook in de PDF', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page);
    await chooseTool(page, nl.edit.pen);
    await page.getByLabel(nl.edit.strokeWidth).selectOption('6');
    // Van links naar rechts, van heel licht naar hard.
    const pen = await stylus(page);
    const start = await pointOn(page, 0, 100, 300);
    await pen.down(start.x, start.y, 0.02);
    for (let i = 1; i <= 40; i += 1) {
      const to = await pointOn(page, 0, 100 + i * 8, 300);
      await pen.move(to.x, to.y, Math.max(0.02, i / 40));
    }
    const end = await pointOn(page, 0, 420, 300);
    await pen.up(end.x, end.y);
    await expect(annotations(page)).toHaveCount(1);
    await expect(annotations(page).first()).toHaveAccessibleName(nl.edit.penOf);
    // Op het scherm een gevulde vorm.
    await expect(annotations(page).first().locator('path').nth(1)).toHaveAttribute(
      'fill',
      '#d92d20',
    );

    const png = await renderToPng(page, await download(page));
    const seen = await probe(page, png, {
      points: [
        [120, 300], // licht gedrukt: op de lijn
        [120, 303], // en vlak eronder al niets meer
        [400, 303], // hard gedrukt: hier nog wel
        [400, 296],
        [400, 308], // maar niet verder dan de dikste pen
      ],
    });
    const [thin, belowThin, thick, aboveThick, belowThick] = seen.colors as number[][];
    expect(thin![0]! - thin![2]!).toBeGreaterThan(20);
    expect(distance(belowThin!, BACKGROUND)).toBeLessThan(20);
    for (const color of [thick, aboveThick]) expect(color![0]! - color![2]!).toBeGreaterThan(100);
    expect(distance(belowThick!, BACKGROUND)).toBeLessThan(20);
  });

  test('de stylus gaat voor de hand die op het scherm rust', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Alleen met een aanraakscherm');
    await openEdit(page);
    await page.keyboard.press('p');
    await pages(page).first().scrollIntoViewIfNeeded();
    const box = (await pages(page).first().boundingBox())!;
    const y = Math.min(box.y + 120, page.viewportSize()!.height - 220);
    const cdp = await page.context().newCDPSession(page);
    const palm = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, dy: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ id: 1, x: box.x + x, y: y + dy }],
      });
    const pen = await stylus(page);
    // De hand ligt er al en schuift; de stylus schrijft een vlakke streep erboven.
    await palm('touchStart', 250, 130);
    await palm('touchMove', 230, 100);
    await pen.down(box.x + 40, y, 0.3);
    for (let i = 1; i <= 10; i += 1) {
      await pen.move(box.x + 40 + i * 18, y + (i % 2) * 6, 0.3 + i / 20);
      await palm('touchMove', 230 - i * 4, 100 + i * 3);
    }
    await palm('touchEnd', 0, 0);
    await pen.move(box.x + 240, y, 0.8);
    await pen.up(box.x + 240, y);

    await expect(annotations(page)).toHaveCount(1);
    const stroke = (await annotations(page).first().locator('path').nth(1).boundingBox())!;
    expect(stroke.width).toBeGreaterThan(195);
    expect(stroke.height).toBeLessThan(15);
    await expect(annotations(page).first().locator('path').nth(1)).toHaveAttribute(
      'fill',
      '#d92d20',
    );
  });

  test('de markeerstift kleurt gelijkmatig in de PDF; twee strepen over elkaar worden donkerder', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page);
    await chooseTool(page, nl.edit.marker);
    // Een streep die op (200, 300) over zichzelf heen gaat, en een tweede die hem kruist op (130, 300).
    await scribble(page, [
      [100, 300],
      [300, 300],
      [300, 380],
      [200, 380],
      [200, 220],
    ]);
    await scribble(page, [
      [130, 240],
      [130, 360],
    ]);
    await expect(annotations(page)).toHaveCount(2);
    await expect(annotations(page).first()).toHaveAccessibleName(nl.edit.markerOf);

    const png = await renderToPng(page, await download(page));
    const seen = await probe(page, png, {
      points: [
        [165, 300], // één keer gekleurd
        [200, 300], // de streep over zichzelf heen
        [130, 300], // twee strepen over elkaar
        [165, 330], // ernaast: leeg
      ],
    });
    const [once, self, twice, beside] = seen.colors as number[][];
    // Geel over lichtblauw: licht, maar met veel minder blauw.
    expect(once![0]!).toBeGreaterThan(200);
    expect(once![2]!).toBeLessThan(190);
    expect(distance(self!, once!)).toBeLessThan(6);
    expect(twice![2]!).toBeLessThan(once![2]! - 30);
    expect(distance(beside!, BACKGROUND)).toBeLessThan(20);
  });

  for (const [key, name] of [
    ['p', nl.edit.penOf],
    ['m', nl.edit.markerOf],
  ] as const) {
    test(`met drie vingers tegelijk tekent alleen de eerste (${name})`, async ({
      page,
      isMobile,
    }) => {
      test.skip(!isMobile, 'Alleen met een aanraakscherm');
      await openEdit(page);
      await page.keyboard.press(key);
      await pages(page).first().scrollIntoViewIfNeeded();
      const box = (await pages(page).first().boundingBox())!;
      const y = Math.min(box.y + 120, page.viewportSize()!.height - 220);
      await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { seen: string[] }).seen = seen;
        for (const type of ['down', 'up', 'cancel']) {
          document.addEventListener(
            `pointer${type}`,
            (event) => seen.push(`${type} ${(event as PointerEvent).pointerId}`),
            true,
          );
        }
      });
      // De eerste vinger gaat vlak naar rechts; de andere twee gaan er ver onder heen en weer.
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: number[][]) =>
        cdp.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: points.map(([id, dx, dy]) => ({ id, x: box.x + dx!, y: y + dy! })),
        });
      await touch('touchStart', [[1, 40, 0]]);
      await touch('touchMove', [[1, 60, 8]]);
      await touch('touchStart', [
        [1, 60, 8],
        [2, 80, 120],
        [3, 200, 140],
      ]);
      for (let i = 1; i <= 8; i += 1) {
        await touch('touchMove', [
          [1, 60 + i * 15, i % 2 ? 0 : 8],
          [2, 80 + i * 10, 120 - i * 2],
          [3, 200 - i * 10, 140],
        ]);
      }
      // De tweede en derde vinger gaan eerst omhoog (alleen de genoemde); de eerste tekent door.
      await touch('touchEnd', [
        [2, 160, 104],
        [3, 120, 140],
      ]);
      await touch('touchMove', [[1, 240, 0]]);
      await touch('touchEnd', []);
      await cdp.detach();
      // Zo kwam het echt binnen: drie vingers neer, en de eerste als laatste omhoog.
      const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
      const ids = seen.filter((entry) => entry.startsWith('down')).map((entry) => entry.slice(5));
      expect(new Set(ids).size).toBe(3);
      expect(seen.slice(-3).map((entry) => entry.slice(0, 2))).toEqual(['up', 'up', 'up']);
      expect(seen.at(-1)).toBe(`up ${ids[0]}`);

      await expect(annotations(page)).toHaveCount(1);
      await expect(annotations(page).first()).toHaveAccessibleName(name);
      const stroke = (await annotations(page).first().locator('path').nth(1).boundingBox())!;
      expect(stroke.width).toBeGreaterThan(190);
      // Alleen het vlakke streepje van de eerste vinger, geen sprongen naar de andere twee.
      expect(stroke.height).toBeLessThan(15);
      await expect(page.getByText(nl.edit.countOne)).toBeVisible();
    });

    test(`op een telefoon teken je met een vinger (${name}): de pagina blijft staan en de streep volgt`, async ({
      page,
      isMobile,
    }) => {
      test.skip(!isMobile, 'Alleen voor de telefoonindeling');
      await openEdit(page);
      await page.keyboard.press(key);
      await pages(page).first().scrollIntoViewIfNeeded();
      const box = (await pages(page).first().boundingBox())!;
      const y = Math.min(box.y + 120, page.viewportSize()!.height - 150);
      await touchDrag(page, { x: box.x + 60, y }, { x: box.x + 220, y: y + 60 });
      await expect(annotations(page)).toHaveCount(1);
      await expect(annotations(page).first()).toHaveAccessibleName(name);
      // Had de vinger de pagina laten scrollen, dan stond de pagina nu elders en was de streep korter.
      // (Het scrollgetal zelf kan wel veranderen: boven de pagina verschijnt de knop Verwijderen, en
      // de browser houdt de pagina dan op zijn plek.)
      const after = (await pages(page).first().boundingBox())!;
      expect(Math.abs(after.y - box.y)).toBeLessThan(2);
      const stroke = (await annotations(page).first().locator('path').nth(1).boundingBox())!;
      expect(stroke.width).toBeGreaterThan(150);
      expect(stroke.height).toBeGreaterThan(50);
    });
  }
});

test.describe('annotaties: op een telefoon en toegankelijkheid', () => {
  test('op een telefoon is alles bereikbaar: gereedschappen, pagina en vaste downloadknop', async ({
    page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'Alleen voor de telefoonindeling');
    await openEdit(page);
    const toolbar = page.getByRole('toolbar', { name: nl.edit.toolbar });
    await expect(toolbar.getByRole('button', { name: nl.edit.text, exact: true })).toBeVisible();
    const save = page.getByRole('button', { name: nl.pages.save });
    const box = (await save.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(page.viewportSize()!.height - 20);
    expect(box.height).toBeGreaterThanOrEqual(44);

    // Een annotatie met het toetsenbord plaatsen werkt ook hier (zonder precies te hoeven tikken).
    await page.keyboard.press('h');
    await pages(page).first().focus();
    await page.keyboard.press('Enter');
    await expect(annotations(page)).toHaveCount(1);
    // De pagina past op het scherm, zonder zijwaarts scrollen.
    const view = (await pages(page).first().boundingBox())!;
    expect(view.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
  });

  for (const width of [360, 412]) {
    test(`Ongedaan maken en Opnieuw blijven op een telefoon in beeld (${width} breed)`, async ({
      page,
      isMobile,
    }) => {
      test.skip(!isMobile, 'Alleen voor de telefoonindeling');
      await page.setViewportSize({ width, height: 800 });
      await openEdit(page);
      const toolbar = page.getByRole('toolbar', { name: nl.edit.toolbar });
      const tool = (name: string) => toolbar.getByRole('button', { name, exact: true });
      const undo = tool(nl.pages.undo);
      const redo = tool(nl.pages.redo);
      const right = async (locator: typeof undo) => {
        const box = (await locator.boundingBox())!;
        return box.x + box.width;
      };
      const bar = (await toolbar.boundingBox())!;
      const start = (await undo.boundingBox())!;
      // Helemaal in de balk, terwijl er meer gereedschappen zijn dan er passen.
      expect(await right(redo)).toBeLessThanOrEqual(bar.x + bar.width);
      // Rechts evenveel ruimte als links van het eerste gereedschap.
      const first = (await tool(nl.edit.select).boundingBox())!;
      expect(bar.x + bar.width - (await right(redo))).toBeCloseTo(first.x - bar.x, 0);
      expect(await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(20);

      // Met de focus schuift het laatste gereedschap ernaast, niet erachter.
      await tool(nl.edit.marker).focus();
      await expect.poll(() => right(tool(nl.edit.marker))).toBeLessThanOrEqual(start.x);
      // Helemaal doorgeschoven staan de knoppen nog op precies dezelfde plek.
      await toolbar.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
      await expect.poll(() => toolbar.evaluate((el) => el.scrollLeft)).toBeGreaterThan(20);
      expect((await undo.boundingBox())!.x).toBeCloseTo(start.x, 0);
      expect(await right(tool(nl.edit.marker))).toBeLessThanOrEqual(start.x);

      // En ze doen het: terug naar het begin, een vak plaatsen en met een tik ongedaan maken.
      await toolbar.evaluate((el) => el.scrollTo({ left: 0 }));
      await tool(nl.edit.highlight).tap();
      await pages(page).first().focus();
      await page.keyboard.press('Enter');
      await expect(annotations(page)).toHaveCount(1);
      await undo.tap();
      await expect(annotations(page)).toHaveCount(0);
      await redo.tap();
      await expect(annotations(page)).toHaveCount(1);
    });
  }

  test('met een tik plaats je tekst en teken je een vak (aanraken)', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Alleen voor de telefoonindeling');
    await openEdit(page);
    // Eerst het gereedschap kiezen: dan verschijnen de opties en schuift de pagina op.
    await page.keyboard.press('r');
    await pages(page).first().scrollIntoViewIfNeeded();
    const box = (await pages(page).first().boundingBox())!;
    const y = Math.min(box.y + 120, page.viewportSize()!.height - 150);
    // Een vak tekenen met een echte vinger (touchscreen.tap van Playwright kan niet slepen).
    await touchDrag(page, { x: box.x + 60, y }, { x: box.x + 200, y: y + 50 });
    await expect(annotations(page)).toHaveCount(1);
    // Bij Selecteren het vak met een vinger verslepen: het schuift mee.
    await pages(page).first().focus();
    await page.keyboard.press('v');
    const shape = (await annotations(page).first().boundingBox())!;
    const middle = { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
    await touchDrag(page, middle, { x: middle.x + 30, y: middle.y + 40 });
    await expect
      .poll(async () => (await annotations(page).first().boundingBox())!.x)
      .toBeGreaterThan(shape.x + 20);
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`het scherm met annotaties is toegankelijk (${theme})`, async ({ page, isMobile }) => {
      await openEdit(page, 2, theme);
      for (const key of ['t', 'h', 'r', 'l']) {
        await page.keyboard.press(key);
        await pages(page).first().focus();
        await page.keyboard.press('Enter');
        if (key === 't') {
          await page.keyboard.type('Voorbeeld');
          await page.keyboard.press('Escape');
        }
      }
      await expect(annotations(page)).toHaveCount(4);
      // Een streep van de pen (die zet je niet met Enter): geselecteerd, met zijn stippelkader.
      if (!isMobile) {
        await page.keyboard.press('p');
        await pages(page)
          .first()
          .evaluate((element) => element.scrollIntoView({ block: 'center' }));
        await drag(page, [100, 470], [300, 520]);
        await page.keyboard.press('m');
        await drag(page, [100, 370], [300, 330]);
        await expect(annotations(page)).toHaveCount(6);
      }
      await page.getByRole('button', { name: nl.info }).click();
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      expect(
        result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`),
      ).toEqual([]);
    });
  }
});
