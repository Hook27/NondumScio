import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { MORE_KEY } from '../src/clip/persist';
import { downloadVia, messages, openPage, SLOW } from './helpers';
import { textOf } from './redact-helpers';

/**
 * Webpagina knippen: een lange screenshot openen, een kader om het artikel trekken, een advertentie
 * weglaten, knippen zetten en de afbeelding opslaan. De screenshot wordt hier in de browser gemaakt:
 * grijze achtergrond, een witte "artikelkaart" met tekstregels en een oranje advertentieblok.
 */

const nl = messages.nl;
const c = nl.clip;

const W = 1200;
const H = 6000;
/** De witte kaart met het artikel, en het advertentieblok erin (bronpixels). */
const CARD = { x: 250, y: 200, w: 700, h: 5600 };
const AD = { y: 2000, h: 500 };

/** Maakt de nagemaakte screenshot als PNG. */
async function makeScreenshot(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(
    ({ W, H, CARD, AD }) => {
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const x = canvas.getContext('2d')!;
      x.fillStyle = '#e9ecef';
      x.fillRect(0, 0, W, H);
      x.fillStyle = '#ffffff';
      x.fillRect(CARD.x, CARD.y, CARD.w, CARD.h);
      x.fillStyle = '#222222';
      for (let y = CARD.y + 40; y < CARD.y + CARD.h - 60; y += 40) {
        if (y >= AD.y - 40 && y < AD.y + AD.h + 40) continue;
        // Om de zes regels een witregel extra, zoals tussen alinea's.
        if (Math.floor(y / 40) % 7 === 0) continue;
        x.fillRect(CARD.x + 30, y, CARD.w - 60, 18);
      }
      x.fillStyle = '#f4a261';
      x.fillRect(CARD.x + 30, AD.y, CARD.w - 60, AD.h);
      return canvas.toDataURL('image/png').split(',')[1]!;
    },
    { W, H, CARD, AD },
  );
  return Buffer.from(base64, 'base64');
}

/** Opent de screenshot via het sleepvak (het verborgen bestandsveld). */
async function openScreenshot(page: Page) {
  await openPage(page, '/#/advanced/clip', { lang: 'nl' });
  const buffer = await makeScreenshot(page);
  await page.locator('#clip-file').setInputFiles({
    name: 'screencapture-www-ad-nl-binnenland-artikel-2026-11-14-19_12_52.png',
    mimeType: 'image/png',
    buffer,
  });
  await expect(page.getByTestId('clip-status')).toHaveText(
    c.msg.loaded.replace('{w}', String(W)).replace('{h}', String(H)),
    SLOW,
  );
}

/** Waar een bronpixel nu op het scherm staat. */
async function screenPoint(page: Page, sx: number, sy: number) {
  const box = (await page.locator('.clip-stage').boundingBox())!;
  const zoom = box.width / W;
  return { x: box.x + sx * zoom, y: box.y + sy * zoom };
}

/** Sleept met de muis van bronpixel a naar bronpixel b. */
async function dragSource(page: Page, a: [number, number], b: [number, number]) {
  const from = await screenPoint(page, ...a);
  const to = await screenPoint(page, ...b);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

const boxes = (page: Page) => page.getByRole('list', { name: c.boxes.list }).getByRole('listitem');
const cuts = (page: Page) => page.getByRole('list', { name: c.cuts.list }).getByRole('listitem');

/** Een korte "screenshot" met echte woorden (om te herkennen), geopend en met een kader eromheen. */
async function openTextShot(page: Page) {
  await openPage(page, '/#/advanced/clip', { lang: 'nl' });
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 700;
    const x = canvas.getContext('2d')!;
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, 1000, 700);
    x.fillStyle = '#111111';
    x.font = '34px Arial, sans-serif';
    const lines = [
      'Rechtbank Amsterdam',
      'De kantonrechter doet uitspraak',
      'in de zaak over de huur van',
      'een woning aan de Keizersgracht.',
    ];
    lines.forEach((line, i) => x.fillText(line, 80, 120 + i * 70));
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  await page.locator('#clip-file').setInputFiles({
    name: 'webpagina.png',
    mimeType: 'image/png',
    buffer: Buffer.from(base64, 'base64'),
  });
  await expect(page.getByTestId('clip-sha')).toBeVisible(SLOW);
  await page.getByTestId('clip-viewport').focus();
  await page.keyboard.press('p');
  const stage = (await page.locator('.clip-stage').boundingBox())!;
  const zoom = stage.width / 1000;
  await page.mouse.move(stage.x + 40 * zoom, stage.y + 50 * zoom);
  await page.mouse.down();
  await page.mouse.move(stage.x + 960 * zoom, stage.y + 450 * zoom, { steps: 6 });
  await page.mouse.up();
  await expect(boxes(page)).toHaveCount(1);
}

test.describe('Webpagina knippen', () => {
  test.beforeEach(({ isMobile }) => {
    test.skip(isMobile, 'Geavanceerd is er alleen op een breed scherm');
  });

  test('kader trekken, advertentie weglaten, ongedaan maken en opslaan', async ({ page }) => {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');

    // Een kader om de witte kaart: de knippen komen er vanzelf bij.
    await dragSource(
      page,
      [CARD.x - 20, CARD.y - 20],
      [CARD.x + CARD.w + 20, CARD.y + CARD.h + 20],
    );
    await expect(boxes(page)).toHaveCount(1);
    await expect(page.getByTestId('clip-status')).toContainText('Kader 1 toegevoegd');
    await expect(cuts(page).first()).toBeVisible();
    const columns = (await cuts(page).count()) + 1;
    await expect(page.locator('.clip-summary')).toContainText(`${columns} kolommen · 1 afbeelding`);

    // Weglaten: een strook over de advertentie deelt het kader in tweeën.
    await page.keyboard.press('w');
    await expect(
      page.getByRole('button', { name: new RegExp(`^${c.tools.cutOut}`) }),
    ).toHaveAttribute('aria-pressed', 'true');
    await dragSource(page, [CARD.x - 40, AD.y - 10], [CARD.x + CARD.w + 40, AD.y + AD.h + 10]);
    await expect(boxes(page)).toHaveCount(2);
    await expect(page.getByTestId('clip-status')).toContainText('weggelaten');

    // Ongedaan maken en opnieuw.
    await page.keyboard.press('Control+z');
    await expect(boxes(page)).toHaveCount(1);
    await page.keyboard.press('Control+y');
    await expect(boxes(page)).toHaveCount(2);

    // Opslaan: eerst het naamvenster met een korte naam, dan een PNG van de juiste maat.
    const size = await page.getByTestId('clip-size').first().textContent();
    const [, width, height] = /(\d+) × (\d+) px/.exec(size ?? '')!;
    const download = await downloadVia(
      page,
      page.getByRole('button', { name: c.preview.save, exact: true }),
    );
    expect(download.suggestedFilename()).toBe('ad-nl_2026-11-14.png');
    const png = await readFile((await download.path())!);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(Number(width));
    expect(png.readUInt32BE(20)).toBe(Number(height));
    await expect(page.getByTestId('clip-status')).toContainText('Opgeslagen: ad-nl_2026-11-14.png');

    // De advertentie zit niet in het resultaat: geen oranje pixels.
    const orange = await page.evaluate(
      async (bytes) => {
        const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        const d = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i]! > 200 && d[i + 1]! > 130 && d[i + 1]! < 190 && d[i + 2]! < 130) n++;
        }
        return n;
      },
      [...png],
    );
    expect(orange).toBe(0);
  });

  test('een knip zetten, verslepen en weghalen; A4 staand', async ({ page }) => {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(
      page,
      [CARD.x - 20, CARD.y - 20],
      [CARD.x + CARD.w + 20, CARD.y + CARD.h + 20],
    );
    await expect(boxes(page)).toHaveCount(1);

    // A4 staand geeft minder kolommen dan A4 liggend.
    const landscape = await cuts(page).count();
    await page.getByLabel(c.layout.ratio).selectOption({ label: c.layout.ratios.a4Portrait });
    await expect.poll(() => cuts(page).count()).toBeLessThan(landscape);

    // Zelf knippen: automatisch staat dan uit.
    await page.getByRole('button', { name: c.cuts.recalc }).click();
    const before = await cuts(page).count();
    await page.keyboard.press('s');
    const spot = await screenPoint(page, CARD.x + 300, 1000);
    await page.mouse.click(spot.x, spot.y);
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.cutAdded);
    await expect(cuts(page)).toHaveCount(before + 1);
    await expect(page.getByLabel(c.layout.auto)).not.toBeChecked();
    await expect(page.locator('.clip-section__subtitle')).toContainText(c.cuts.manual);

    // De nieuwe knip (gekozen) omlaag slepen: hij landt op een witregel verderop.
    const selected = page
      .getByRole('list', { name: c.cuts.list })
      .locator('.clip-list__item.is-selected .clip-list__pick');
    const yOf = async () => Number(/y (\d+)/.exec((await selected.textContent()) ?? '')![1]);
    const y0 = await yOf();
    const grip = await screenPoint(page, CARD.x + 300, y0);
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    const target = await screenPoint(page, CARD.x + 300, y0 + 400);
    await page.mouse.move(target.x, target.y, { steps: 8 });
    await page.mouse.up();
    await expect.poll(yOf).toBeGreaterThan(y0 + 300);
    await expect(cuts(page)).toHaveCount(before + 1);

    // De gekozen knip met Delete weghalen.
    await page.keyboard.press('Delete');
    await expect(cuts(page)).toHaveCount(before);
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.cutRemoved);
  });

  test('witranden bijsnijden, bronvermelding en exact A4 staand', async ({ page }) => {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');

    // Een ruim kader met grijs eromheen; bijsnijden laat alleen de tekst (met kleine marge) over.
    // Hier met de knop, dus eerst "Nieuw kader meteen bijsnijden" uit.
    await page.getByLabel(c.boxes.autoTrim).uncheck();
    await dragSource(page, [20, 20], [W - 20, H - 20]);
    await expect(boxes(page)).toHaveCount(1);
    await page.getByRole('button', { name: c.boxes.trimOne }).click();
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.trimmedOne);
    const [x, y, w] = /(\d+),(\d+) · (\d+)×/
      .exec((await boxes(page).first().textContent()) ?? '')!
      .slice(1)
      .map(Number) as [number, number, number];
    // De tekst begint op x = CARD.x + 30, binnen de witte kaart; het grijs is weg.
    expect(x).toBeGreaterThanOrEqual(CARD.x + 22);
    expect(x).toBeLessThanOrEqual(CARD.x + 30);
    expect(y).toBeGreaterThan(CARD.y);
    expect(x + w).toBeLessThanOrEqual(CARD.x + CARD.w - 22);

    // Bronvermelding en exact A4 staand.
    await page.getByLabel(c.layout.ratio).selectOption({ label: c.layout.ratios.a4Portrait });
    await page.getByLabel(c.layout.exactRatio).check();
    await page.getByLabel(c.caption.toggle).check();
    await page.getByLabel(c.caption.url).fill('https://www.ad.nl/binnenland/artikel');
    await page.getByLabel(c.caption.note).fill('Dossier 12');
    await expect(page.getByLabel(c.caption.date)).toHaveValue('2026-11-14');

    const download = await downloadVia(
      page,
      page.getByRole('button', { name: c.preview.save, exact: true }),
    );
    const png = await readFile((await download.path())!);
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    expect(Math.abs(width / height - 0.7071)).toBeLessThan(0.002);

    // Onderaan de lichtblauwe band van de bronvermelding, met donkere tekst erin.
    const band = await page.evaluate(
      async (bytes) => {
        const bitmap = await createImageBitmap(
          new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
        );
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        const W = bitmap.width;
        const H = bitmap.height;
        const d = ctx.getImageData(0, 0, W, H).data;
        const isBand = (x: number, y: number) => {
          const i = (y * W + x) * 4;
          return d[i] === 0xe8 && d[i + 1] === 0xf1 && d[i + 2] === 0xfb;
        };
        // Van onder naar boven: zolang de linkerrand lichtblauw is, zit je in de band.
        let top = H;
        while (top > 0 && isBand(2, top - 1)) top--;
        let ink = 0;
        for (let y = top; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            if (d[i]! < 100 && d[i + 1]! < 100 && d[i + 2]! < 120) ink++;
          }
        }
        return { rows: H - top, ink, full: [0, W - 1].every((x) => isBand(x, H - 1)) };
      },
      [...png],
    );
    expect(band.rows).toBeGreaterThan(40);
    expect(band.full).toBe(true);
    expect(band.ink).toBeGreaterThan(100);
  });

  test('na herladen komen het werk aan de screenshot en de keuzes terug', async ({ page }) => {
    await openScreenshot(page);
    // De SHA-256 staat bij de naam zodra hij berekend is; pas daarna wordt er bewaard.
    await expect(page.getByTestId('clip-sha')).toBeVisible();
    await page.getByLabel(c.layout.ratio).selectOption({ label: c.layout.ratios.a4Portrait });
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(
      page,
      [CARD.x - 20, CARD.y - 20],
      [CARD.x + CARD.w + 20, CARD.y + CARD.h + 20],
    );
    await expect(boxes(page)).toHaveCount(1);
    const box = await boxes(page).first().textContent();
    await page.getByLabel(c.caption.toggle).check();
    await page.getByLabel(c.caption.note).fill('dossier 12');
    // Bewaren gebeurt kort na de laatste wijziging.
    await page.waitForTimeout(1000);

    await page.reload();
    await expect(page.getByLabel(c.layout.ratio)).toHaveValue('a4Portrait');
    await page.locator('#clip-file').setInputFiles({
      name: 'screencapture-www-ad-nl-binnenland-artikel-2026-11-14-19_12_52.png',
      mimeType: 'image/png',
      buffer: await makeScreenshot(page),
    });
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.restoredOne, SLOW);
    await expect(boxes(page)).toHaveCount(1);
    await expect(boxes(page).first()).toHaveText(box!);
    await expect(page.getByLabel(c.caption.note)).toHaveValue('dossier 12');

    // Ctrl+Z maakt het herstellen ongedaan.
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('Control+z');
    await expect(boxes(page)).toHaveCount(0);
  });

  test('project opslaan, en later weer laden (ook vóór de screenshot)', async ({ page }) => {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(page, [CARD.x - 20, CARD.y - 20], [CARD.x + CARD.w + 20, AD.y - 20]);
    await dragSource(
      page,
      [CARD.x - 20, AD.y + AD.h + 20],
      [CARD.x + CARD.w + 20, CARD.y + CARD.h + 20],
    );
    await expect(boxes(page)).toHaveCount(2);

    const download = await downloadVia(page, page.getByRole('button', { name: c.project.save }));
    expect(download.suggestedFilename()).toBe('ad-nl_2026-11-14.knipper.json');
    const json = await readFile((await download.path())!, 'utf8');
    const project = JSON.parse(json) as { app: string; boxes: unknown[]; bron: { sha256: string } };
    expect(project.app).toBe('pagina-knipper');
    expect(project.boxes).toHaveLength(2);
    expect(project.bron.sha256).toMatch(/^[0-9a-f]{64}$/);

    // Opnieuw beginnen (zonder bewaard werk), dan eerst het project, daarna de screenshot.
    await openPage(page, '/#/advanced/clip', { lang: 'nl' });
    await page.locator('#clip-file').setInputFiles({
      name: 'werk.knipper.json',
      mimeType: 'application/json',
      buffer: Buffer.from(json),
    });
    await expect(page.getByTestId('clip-status')).toContainText('Project gelezen');
    await page.locator('#clip-file').setInputFiles({
      name: 'screencapture-www-ad-nl-binnenland-artikel-2026-11-14-19_12_52.png',
      mimeType: 'image/png',
      buffer: await makeScreenshot(page),
    });
    await expect(page.getByTestId('clip-status')).toHaveText(
      c.msg.appliedOther.replace('{n}', '2'),
      SLOW,
    );
    await expect(boxes(page)).toHaveCount(2);
  });

  test('een project bij een andere screenshot: eerst vragen', async ({ page }) => {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(
      page,
      [CARD.x - 20, CARD.y - 20],
      [CARD.x + CARD.w + 20, CARD.y + CARD.h + 20],
    );
    const download = await downloadVia(page, page.getByRole('button', { name: c.project.save }));
    const json = JSON.parse(await readFile((await download.path())!, 'utf8')) as {
      bron: { W: number };
    };
    // Een project dat bij een bredere screenshot hoort.
    json.bron.W = W + 100;
    await page.locator('input[type="file"][accept=".json,application/json"]').setInputFiles({
      name: 'ander.knipper.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(json)),
    });
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(c.project.mismatchTitle);
    await expect(dialog).toContainText(`${W + 100} × ${H} px`);
    await dialog.getByRole('button', { name: c.project.apply }).click();
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.appliedOne);
  });

  test('opslaan als PDF: één bestand, een A4-pagina per afbeelding', async ({ page }) => {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(
      page,
      [CARD.x - 20, CARD.y - 20],
      [CARD.x + CARD.w + 20, CARD.y + CARD.h + 20],
    );
    await expect(boxes(page)).toHaveCount(1);

    // Meerdere afbeeldingen van twee kolommen, en de bronvermelding met een URL (de titel).
    await page.getByLabel(c.layout.many).check();
    await page.getByLabel(c.layout.perImgLabel).fill('2');
    await page.getByLabel(c.output.format).selectOption({ label: c.output.formats.pdf });
    await expect(page.getByText(c.output.pdfHint)).toBeVisible();
    await expect(page.getByLabel(c.output.quality)).toBeHidden();
    await page.getByLabel(c.caption.toggle).check();
    await page.getByLabel(c.caption.url).fill('https://www.ad.nl/binnenland/artikel');
    const images = await page.getByTestId('clip-size').count();
    expect(images).toBeGreaterThan(1);

    const download = await downloadVia(
      page,
      page.getByRole('button', { name: c.preview.save, exact: true }),
    );
    expect(download.suggestedFilename()).toBe('ad-nl_2026-11-14.pdf');
    const doc = await PDFDocument.load(await readFile((await download.path())!));
    expect(doc.getPageCount()).toBe(images);
    for (const p of doc.getPages()) {
      const { width, height } = p.getSize();
      // A4, staand of liggend (595 × 842 punten).
      expect([Math.round(Math.min(width, height)), Math.round(Math.max(width, height))]).toEqual([
        595, 842,
      ]);
    }
    expect(doc.getTitle()).toBe('https://www.ad.nl/binnenland/artikel');
    await expect(page.getByTestId('clip-status')).toContainText('ad-nl_2026-11-14.pdf');
  });

  test('PDF met tekstherkenning: de woorden zijn in de PDF te vinden', async ({ page }) => {
    test.setTimeout(120_000);
    await openTextShot(page);
    await page.getByLabel(c.output.format).selectOption({ label: c.output.formats.pdf });
    await expect(page.getByLabel(c.output.ocr)).not.toBeChecked();
    await page.getByLabel(c.output.ocr).check();
    await expect(page.getByText(c.output.ocrHint)).toBeVisible();

    await page.getByRole('button', { name: c.preview.save, exact: true }).click();
    const dialog = page.getByRole('dialog');
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 90_000 }),
      dialog.getByRole('button', { name: nl.saveDialog.download }).click(),
    ]);
    const text = (await textOf(await readFile((await download.path())!))).join(' ');
    for (const word of ['Rechtbank', 'Amsterdam', 'uitspraak', 'kantonrechter']) {
      expect(text).toContain(word);
    }
    await expect(page.getByTestId('clip-status')).toContainText('webpagina.pdf');
  });

  test('PDF met tekstherkenning: stoppen slaat niets op', async ({ page }) => {
    test.setTimeout(60_000);
    await openTextShot(page);
    await page.getByLabel(c.output.format).selectOption({ label: c.output.formats.pdf });
    await page.getByLabel(c.output.ocr).check();
    let downloaded = false;
    page.on('download', () => {
      downloaded = true;
    });
    await page.getByRole('button', { name: c.preview.save, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: nl.saveDialog.download }).click();
    await page.getByRole('button', { name: c.preview.stop }).click();
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.stopped);
    await expect(page.getByRole('button', { name: c.preview.stop })).toBeHidden();
    await expect(page.getByRole('button', { name: c.preview.save, exact: true })).toBeEnabled();
    await page.waitForTimeout(500);
    expect(downloaded).toBe(false);
  });

  test('stoppen terwijl de tekstherkenning laadt: de melding blijft, de herkenner gaat dicht', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openTextShot(page);
    await page.getByLabel(c.output.format).selectOption({ label: c.output.formats.pdf });
    await page.getByLabel(c.output.ocr).check();
    const workers = page.workers().length;
    await page.getByRole('button', { name: c.preview.save, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: nl.saveDialog.download }).click();
    // Pas stoppen als de herkenner aan het laden is.
    const status = page.getByTestId('clip-status');
    await expect(status).toContainText(c.msg.ocrLoading.split('{p}')[0]!.trim(), SLOW);
    await page.getByRole('button', { name: c.preview.stop }).click();
    await expect(status).toHaveText(c.msg.stopped);
    // De herkenner laadt nog uit, maar wordt daarna gesloten: zijn werker verdwijnt weer.
    await expect.poll(() => page.workers().length, { timeout: 60_000 }).toBe(workers);
    // En de voortgang van dat laden heeft "Gestopt" niet overschreven.
    await expect(status).toHaveText(c.msg.stopped);
  });

  test('PDF zonder tekstherkenning: stoppen slaat ook niets op', async ({ page }) => {
    await openTextShot(page);
    await page.getByLabel(c.output.format).selectOption({ label: c.output.formats.pdf });
    // Het maken van de afbeelding duurt hier even, zodat er tijd is om te stoppen.
    await page.evaluate(() => {
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        setTimeout(() => toBlob.apply(this, args), 1500);
      };
    });
    let downloaded = false;
    page.on('download', () => {
      downloaded = true;
    });
    await page.getByRole('button', { name: c.preview.save, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: nl.saveDialog.download }).click();
    const stop = page.getByRole('button', { name: c.preview.stop });
    await stop.click();
    // Klaar als de Stoppen-knop weg is; dan mag er niets gedownload zijn.
    await expect(stop).toBeHidden(SLOW);
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.stopped);
    expect(downloaded).toBe(false);
  });

  /** Een lang artikel als veel losse PNG's (één kolom per afbeelding), met vertraagd opslaan. */
  async function manyImages(page: Page) {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(
      page,
      [CARD.x - 20, CARD.y - 20],
      [CARD.x + CARD.w + 20, CARD.y + CARD.h + 20],
    );
    await expect(boxes(page)).toHaveCount(1);
    await page.getByLabel(c.layout.many).check();
    await page.getByLabel(c.layout.perImgLabel).fill('1');
    await expect(page.getByTestId('clip-size')).not.toHaveCount(1);
    // Het maken van elke afbeelding duurt hier even, zodat er tijd is om te stoppen.
    await page.evaluate(() => {
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        setTimeout(() => toBlob.apply(this, args), 1500);
      };
    });
    const downloads: string[] = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    return downloads;
  }

  test('afbeeldingen: stoppen na de eerste, de rest wordt niet meer opgeslagen', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const downloads = await manyImages(page);
    const total = await page.getByTestId('clip-size').count();
    // Via Alles opslaan in het grote voorbeeld: dat gaat dicht, zodat Stoppen bereikbaar is.
    await page.getByRole('button', { name: c.preview.open, exact: true }).click();
    const preview = page.getByRole('dialog', { name: c.preview.title });
    await preview.getByRole('button', { name: c.preview.saveAll }).click();
    const first = page.waitForEvent('download');
    // Het naamvenster komt boven het grote voorbeeld.
    await page.getByRole('dialog').getByRole('button', { name: nl.saveDialog.download }).click();
    await expect(preview).toBeHidden();
    const stop = page.getByRole('button', { name: c.preview.stop });
    await expect(stop).toBeVisible();
    await expect(page.getByRole('button', { name: c.preview.save, exact: true })).toBeDisabled();
    await first;
    await stop.click();
    await expect(stop).toBeHidden(SLOW);
    await expect(page.getByTestId('clip-status')).toHaveText(
      c.msg.stoppedPartOne.replace('{total}', String(total)),
    );
    // Ook later komt er niets meer bij.
    await page.waitForTimeout(2500);
    expect(downloads).toHaveLength(1);
    await expect(page.getByRole('button', { name: c.preview.save, exact: true })).toBeEnabled();
  });

  test('afbeeldingen: stoppen voor de eerste slaat niets op', async ({ page }) => {
    const downloads = await manyImages(page);
    await page.getByRole('button', { name: c.preview.save, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: nl.saveDialog.download }).click();
    const stop = page.getByRole('button', { name: c.preview.stop });
    await stop.click();
    await expect(stop).toBeHidden(SLOW);
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.stopped);
    await page.waitForTimeout(2000);
    expect(downloads).toHaveLength(0);
  });

  test('de coördinaten van de muis laten het beeld niet verspringen', async ({ page }) => {
    // 91 vensterbreedtes: los duurt dit 20 à 25 s, in een volle run soms meer dan de standaard 30 s.
    test.setTimeout(60_000);
    // Bij elke vensterbreedte: ook waar de knoppenbalk net op één regel past (daar ging het mis).
    await openScreenshot(page);
    const viewport = page.getByTestId('clip-viewport');
    const coords = page.getByTestId('clip-coords');
    for (let width = 1100; width <= 2000; width += 10) {
      await page.setViewportSize({ width, height: 900 });
      await page.mouse.move(5, 5);
      await expect(coords).toBeHidden();
      const before = await viewport.boundingBox();
      const stage = (await page.locator('.clip-stage').boundingBox())!;
      await page.mouse.move(stage.x + stage.width / 2, stage.y + 100);
      await expect(coords).toBeVisible();
      expect(await viewport.boundingBox(), `${width} px`).toEqual(before);
    }
  });

  test('de pagina zelf schuift niet, ook niet onderaan een lang linkervak', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await openScreenshot(page);
    const pane = page.locator('.workspace__tools');
    // Het linkervak is langer dan het venster en schuift zelf; anders toetst dit niets.
    expect(await pane.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
      true,
    );
    /** De pagina zelf heeft niets om te schuiven. */
    const pageFits = () =>
      page.evaluate(
        () => document.documentElement.scrollHeight <= document.documentElement.clientHeight,
      );
    expect(await pageFits()).toBe(true);
    await pane.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    expect(await pageFits()).toBe(true);
  });

  test('de melding blijft in beeld, ook bovenin een lang linkervak', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await openScreenshot(page);
    const pane = page.locator('.workspace__tools');
    const status = page.getByTestId('clip-status');
    await pane.evaluate((element) => element.scrollTo(0, 0));
    await expect(status).toBeInViewport({ ratio: 1 });
    // Een nieuwe melding komt op dezelfde plek, terwijl je bovenin blijft.
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(page, [CARD.x - 20, CARD.y - 20], [CARD.x + CARD.w + 20, CARD.y + 400]);
    await expect(status).toContainText('Kader 1 toegevoegd');
    await expect(status).toBeInViewport({ ratio: 1 });
    await pane.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(status).toBeInViewport({ ratio: 1 });
  });

  test('met Tab door het linkervak: geen veld verdwijnt achter de knoppen en de melding', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await openScreenshot(page);
    const pane = page.locator('.workspace__tools');
    await pane.evaluate((element) => {
      element.scrollTo(0, 0);
      (element.querySelector('button, input, select, label.button') as HTMLElement).focus();
    });
    let inPane = 0;
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const hidden = await page.evaluate(() => {
        const focused = document.activeElement as HTMLElement | null;
        const pane = document.querySelector('.workspace__tools')!;
        if (!focused || !pane.contains(focused)) return null;
        // De balk onderaan zelf (Groot voorbeeld, Opslaan) mag focus krijgen.
        const footer = document.querySelector('.clip-footer')!;
        if (footer.contains(focused)) return '';
        const f = focused.getBoundingClientRect();
        const s = footer.getBoundingClientRect();
        return f.bottom > s.top + 1 && f.top < s.bottom ? focused.outerHTML.slice(0, 80) : '';
      });
      if (hidden === null) continue;
      inPane++;
      expect(hidden, `stap ${i + 1}`).toBe('');
    }
    expect(inPane).toBeGreaterThan(10);
  });

  test('getallen typen: tussendoor springt het veld niet naar de grens', async ({ page }) => {
    await openScreenshot(page);
    await page.getByLabel(c.output.format).selectOption({ label: c.output.formats.jpeg });
    const quality = page.getByLabel(c.output.quality);
    const remembered = () =>
      page.evaluate(() => JSON.parse(localStorage.getItem('nondumscio:clip:options')!).q as number);
    // 85 typen, rustig: de "8" ligt onder het minimum (40), maar mag blijven staan.
    await quality.click();
    await quality.press('Control+a');
    await quality.press('8');
    await page.waitForTimeout(300);
    await expect(quality).toHaveValue('8');
    await quality.press('5');
    await expect(quality).toHaveValue('85');
    await quality.press('Tab');
    await expect(quality).toHaveValue('85');
    expect(await remembered()).toBe(85);
    // Te klein, en dan het veld verlaten: dan pas begrensd.
    await quality.click();
    await quality.press('Control+a');
    await quality.press('5');
    await quality.press('Tab');
    await expect(quality).toHaveValue('40');
    expect(await remembered()).toBe(40);
    // Leeg maken en verlaten: de oude waarde komt terug.
    await quality.click();
    await quality.press('Control+a');
    await quality.press('Backspace');
    await quality.press('Enter');
    await expect(quality).toHaveValue('40');
  });

  test('een nieuw kader wordt meteen bijgesneden, met het vinkje uit niet', async ({ page }) => {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await expect(page.getByLabel(c.boxes.autoTrim)).toBeChecked();
    /** Plaats en maat van kader n uit de lijst. */
    const boxAt = async (n: number) =>
      /(\d+),(\d+) · (\d+)×(\d+)/
        .exec((await boxes(page).nth(n).textContent()) ?? '')!
        .slice(1)
        .map(Number) as [number, number, number, number];

    // Een kader dat 40 px buiten de witte kaart uitsteekt, in het grijs.
    await dragSource(page, [CARD.x - 40, CARD.y - 40], [CARD.x + CARD.w + 40, CARD.y + 1200]);
    await expect(boxes(page)).toHaveCount(1);
    const status = page.getByTestId('clip-status');
    await expect(status).toContainText('bijgesneden tot de inhoud');
    const [x, y, w, h] = await boxAt(0);
    await expect(status).toHaveText(
      c.msg.boxAddedTrimmed.replace('{n}', '1').replace('{w}', String(w)).replace('{h}', String(h)),
    );
    // De tekst begint op x = CARD.x + 30: hooguit 8 px wit erbij, geen grijs.
    expect(x).toBeGreaterThanOrEqual(CARD.x + 22);
    expect(x).toBeLessThanOrEqual(CARD.x + 30);
    expect(x + w).toBeLessThanOrEqual(CARD.x + CARD.w - 22);
    expect(y).toBeGreaterThan(CARD.y);
    // De knippen vallen nu tussen de tekstregels (die beginnen om de 40 px, 18 px hoog).
    const ys = (await cuts(page).allTextContents()).map((t) => Number(/y (\d+)/.exec(t)![1]));
    expect(ys.length).toBeGreaterThan(0);
    for (const cy of ys)
      expect((cy - (CARD.y + 40)) % 40, `knip op y ${cy}`).toBeGreaterThanOrEqual(18);

    // Ctrl+Z zet de getrokken rand terug, met het grijs.
    await page.keyboard.press('Control+z');
    await expect(status).toHaveText(c.msg.undone);
    const [drawnX, , drawnW] = await boxAt(0);
    expect(drawnX).toBeLessThanOrEqual(CARD.x - 35);
    expect(drawnX + drawnW).toBeGreaterThanOrEqual(CARD.x + CARD.w + 35);

    // Met het vinkje uit blijft een nieuw kader zoals je het trekt; dat wordt onthouden.
    await page.getByLabel(c.boxes.autoTrim).uncheck();
    await dragSource(page, [CARD.x - 40, 3000], [CARD.x + CARD.w + 40, 4000]);
    await expect(boxes(page)).toHaveCount(2);
    await expect(status).toContainText('Kader 2 toegevoegd (');
    await expect(status).not.toContainText('bijgesneden');
    const [secondX] = await boxAt(1);
    expect(secondX).toBeLessThanOrEqual(CARD.x - 35);
    const remembered = await page.evaluate(
      () => JSON.parse(localStorage.getItem('nondumscio:clip:options')!).autoTrim as boolean,
    );
    expect(remembered).toBe(false);
  });

  test('PDF: de tekstgrootte op A4, een waarschuwing als die te klein is, en Zo instellen', async ({
    page,
  }) => {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(
      page,
      [CARD.x - 20, CARD.y - 20],
      [CARD.x + CARD.w + 20, CARD.y + CARD.h + 20],
    );
    await expect(boxes(page)).toHaveCount(1);
    const text = page.getByTestId('clip-pdf-text');
    // Bij PNG geen tekstgrootte op A4.
    await expect(text).toHaveCount(0);
    await page.getByLabel(c.output.format).selectOption({ label: c.output.formats.pdf });

    // Eén afbeelding van dit lange artikel: de tekst wordt te klein, met een voorstel.
    await expect(text).toContainText('Tekst op A4: ±');
    await expect(text).toContainText(c.preview.pdfTooSmall);
    const points = (value: string) => Number(/± ([\d,]+) pt/.exec(value)![1]!.replace(',', '.'));
    expect(points((await text.textContent())!)).toBeLessThan(7);
    const advice = page.locator('.clip-summary__advice');
    await expect(advice).toContainText('Met Meerdere afbeeldingen en 2 kolommen per afbeelding');
    const promised = points((await advice.textContent())!);
    expect(promised).toBeGreaterThanOrEqual(8);

    await advice.getByRole('button', { name: c.preview.pdfApply }).click();
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.adviceOther.replace('{n}', '2'));
    await expect(page.getByLabel(c.layout.many)).toBeChecked();
    await expect(page.getByLabel(c.layout.perImgLabel)).toHaveValue('2');
    // Nu groot genoeg: de belofte klopt, en de waarschuwing en het voorstel zijn weg.
    await expect(text).not.toContainText(c.preview.pdfTooSmall);
    expect(points((await text.textContent())!)).toBe(promised);
    await expect(advice).toHaveCount(0);
  });

  test('bronvermelding uit: geen velden; Meer instellingen klapt in, telt en wordt onthouden', async ({
    page,
  }) => {
    await openScreenshot(page);
    // De velden van de bronvermelding staan er alleen als hij aan staat.
    const url = page.getByLabel(c.caption.url);
    await expect(url).toHaveCount(0);
    await page.getByLabel(c.caption.toggle).check();
    await expect(url).toBeVisible();
    await page.getByLabel(c.caption.toggle).uncheck();
    await expect(url).toHaveCount(0);

    // Meer instellingen: standaard dicht, zonder teller.
    const title = page.locator('.clip-more__title');
    const gap = page.getByLabel(c.layout.gapCol);
    await expect(title).toHaveText(c.layout.more);
    await expect(gap).toBeHidden();
    await title.click();
    await expect(gap).toBeVisible();
    // Een andere witruimte: de kop telt hem, ook als het blok weer dicht is.
    await gap.fill('20');
    await gap.press('Tab');
    await expect(title).toContainText(c.layout.changedOne);
    await page.getByLabel(c.layout.snap).uncheck();
    await expect(title).toContainText(c.layout.changedOther.replace('{n}', '2'));
    await title.click();
    await expect(gap).toBeHidden();
    await expect(title).toContainText(c.layout.changedOther.replace('{n}', '2'));

    // Open of dicht wordt onthouden, net als de keuzes. Het bewaren gebeurt bij de toggle-gebeurtenis
    // van <details>, en die komt pas na de klik: eerst wachten tot het bewaard is, dan herladen.
    await title.click();
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), MORE_KEY)).toBe('1');
    await page.reload();
    await expect(page.getByLabel(c.layout.gapCol)).toBeVisible();
    await expect(page.getByLabel(c.layout.gapCol)).toHaveValue('20');
    await expect(page.locator('.clip-more__title')).toContainText(
      c.layout.changedOther.replace('{n}', '2'),
    );
  });

  test('Opslaan en Groot voorbeeld blijven onderaan in beeld, ook als je bovenin werkt', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await openScreenshot(page);
    const save = page.getByRole('button', { name: c.preview.save, exact: true });
    const open = page.getByRole('button', { name: c.preview.open, exact: true });
    // Zonder kaders valt er niets op te slaan.
    await expect(save).toBeDisabled();
    await expect(open).toBeDisabled();
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(page, [CARD.x - 20, CARD.y - 20], [CARD.x + CARD.w + 20, CARD.y + 400]);
    await expect(boxes(page)).toHaveCount(1);

    // Bovenin het lange linkervak: het voorbeeld staat buiten beeld, de knoppen niet.
    const pane = page.locator('.workspace__tools');
    await pane.evaluate((element) => element.scrollTo(0, 0));
    await expect(page.locator('#clip-preview-heading')).not.toBeInViewport();
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(open).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('clip-status')).toBeInViewport({ ratio: 1 });
    // De sneltoets staat op de knop.
    await expect(save).toContainText('Ctrl+S');
    await expect(save).toHaveAttribute('aria-keyshortcuts', 'Control+S');

    await open.click();
    const preview = page.getByRole('dialog', { name: c.preview.title });
    await expect(preview).toBeVisible();
    await preview.getByRole('button', { name: c.preview.close }).click();
    await expect(preview).toBeHidden();

    const download = await downloadVia(page, save);
    expect(download.suggestedFilename()).toBe('ad-nl_2026-11-14.png');
    await expect(page.getByTestId('clip-status')).toContainText('Opgeslagen: ad-nl_2026-11-14.png');
  });

  test('Stoppen staat onderaan in beeld, en Ctrl+S doet tijdens het opslaan niets', async ({
    page,
  }) => {
    await openTextShot(page);
    await page.getByLabel(c.output.format).selectOption({ label: c.output.formats.pdf });
    // Het maken van de afbeelding duurt hier even, zodat er tijd is om te stoppen.
    await page.evaluate(() => {
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        setTimeout(() => toBlob.apply(this, args), 1500);
      };
    });
    let downloaded = false;
    page.on('download', () => {
      downloaded = true;
    });
    await page.locator('.workspace__tools').evaluate((element) => element.scrollTo(0, 0));
    const save = page.getByRole('button', { name: c.preview.save, exact: true });
    await save.click();
    await page.getByRole('dialog').getByRole('button', { name: nl.saveDialog.download }).click();
    const stop = page.getByRole('button', { name: c.preview.stop });
    await expect(stop).toBeInViewport({ ratio: 1 });
    await expect(save).toBeDisabled();
    // Nog eens opslaan met de sneltoets: geen tweede naamvenster.
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(300);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await stop.click();
    await expect(stop).toBeHidden(SLOW);
    await expect(page.getByTestId('clip-status')).toHaveText(c.msg.stopped);
    await expect(save).toBeEnabled();
    expect(downloaded).toBe(false);
  });

  test('sluiten vraagt eerst, en de geladen weergave is toegankelijk', async ({ page }) => {
    await openScreenshot(page);
    await page.getByTestId('clip-viewport').focus();
    await page.keyboard.press('p');
    await dragSource(
      page,
      [CARD.x - 20, CARD.y - 20],
      [CARD.x + CARD.w + 20, CARD.y + CARD.h + 20],
    );
    await expect(boxes(page)).toHaveCount(1);

    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      expect(
        result.violations.map((v) => ({
          regel: v.id,
          elementen: v.nodes.map((n) => n.target.join(' ')),
        })),
        `thema ${theme}`,
      ).toEqual([]);
    }

    await page.getByRole('button', { name: c.close, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(c.closeAsk.text);
    await dialog.getByRole('button', { name: c.closeAsk.confirm }).click();
    await expect(page.getByRole('heading', { name: c.dropTitle })).toBeVisible();
  });
});

test.describe('Webpagina knippen op een tablet', () => {
  // Een breed scherm met aanraking: op een telefoon is dit onderdeel er niet.
  test.use({ hasTouch: true });
  test.beforeEach(({ isMobile }) => {
    test.skip(isMobile, 'Geavanceerd is er alleen op een breed scherm');
  });

  test('met meer vingers sleept alleen de eerste: een kader, en het beeld met de hand', async ({
    page,
  }) => {
    await openScreenshot(page);
    await page.getByLabel(c.boxes.autoTrim).uncheck();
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
    const viewport = page.getByTestId('clip-viewport');
    const area = (await viewport.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    /** Vingers als [nummer, x, y], gerekend vanaf de hoek van het beeldvak. */
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: number[][]) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([id, x, y]) => ({ id, x: area.x + x!, y: area.y + y! })),
      });
    /** De eerste vinger gaat van (60, 60) naar (260, 200); twee andere bewegen er dwars doorheen. */
    const threeFingers = async () => {
      await touch('touchStart', [[1, 60, 60]]);
      await touch('touchMove', [[1, 80, 74]]);
      await touch('touchStart', [
        [1, 80, 74],
        [2, 340, 250],
        [3, 300, 80],
      ]);
      for (let i = 1; i <= 8; i += 1) {
        await touch('touchMove', [
          [1, 80 + i * 20, 74 + i * 14],
          [2, 340 - i * 10, 250 - i * 6],
          [3, 300 + i * 8, 80 + i * 20],
        ]);
      }
      // De andere gaan eerst omhoog (alleen de genoemde); de eerste sleept door.
      await touch('touchEnd', [
        [2, 260, 202],
        [3, 364, 240],
      ]);
      await touch('touchMove', [[1, 260, 200]]);
      await touch('touchEnd', []);
    };

    const stage = (await page.locator('.clip-stage').boundingBox())!;
    const zoom = stage.width / W;
    await threeFingers();
    await expect(page.getByTestId('clip-status')).toContainText('Kader 1 toegevoegd (');
    await expect(boxes(page)).toHaveCount(1);
    const shown = (await boxes(page).first().textContent())!;
    const box = /(\d+),(\d+) · (\d+)×(\d+)/.exec(shown)!.slice(1).map(Number);
    const wanted = [
      (area.x + 60 - stage.x) / zoom,
      (area.y + 60 - stage.y) / zoom,
      200 / zoom,
      140 / zoom,
    ];
    box.forEach((value, i) => expect(Math.abs(value - wanted[i]!), shown).toBeLessThanOrEqual(3));

    // Zo kwam het echt binnen: drie vingers neer, en de eerste als laatste omhoog.
    const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    const ids = seen.filter((entry) => entry.startsWith('down')).map((entry) => entry.slice(5));
    expect(new Set(ids).size).toBe(3);
    expect(seen).toHaveLength(6);
    expect(seen.at(-1)).toBe(`up ${ids[0]}`);

    // Met de hand: het beeld volgt de eerste vinger, 140 px omlaag.
    await page.getByRole('button', { name: c.tools.hand }).click();
    await viewport.evaluate((element) => (element.scrollTop = 600));
    await threeFingers();
    expect(await viewport.evaluate((element) => element.scrollTop)).toBeCloseTo(460, 0);
    await expect(boxes(page)).toHaveCount(1);
    await cdp.detach();
  });
});
