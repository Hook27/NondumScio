import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { downloadVia, messages, openPage, SLOW } from './helpers';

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

  test('de coördinaten van de muis laten het beeld niet verspringen', async ({ page }) => {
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
