import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { pdfFile } from './fixtures';
import { messages, openPage, SLOW } from './helpers';
import { download, textOf } from './redact-helpers';

const nl = messages.nl;
const w = nl.edit.watermark;

const pages = (page: Page) => page.locator('.annotate-page');
const marks = (page: Page) => page.locator('.annotate-watermark');

/** Zet het midden van de eerste pagina in beeld en sleept daar, dwars door het watermerk. */
async function dragAcrossMiddle(page: Page) {
  const frame = pages(page).first();
  await frame.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const box = (await frame.boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(middle.x - 60, middle.y - 50);
  await page.mouse.down();
  await page.mouse.move(middle.x + 60, middle.y + 50, { steps: 8 });
  await page.mouse.up();
}

async function openEdit(page: Page, pageCount: number, theme: 'light' | 'dark' = 'light') {
  await openPage(page, '/#/edit', { lang: 'nl', theme });
  await page.locator('#pdf-file').setInputFiles(await pdfFile('rapport.pdf', pageCount));
  await expect(pages(page).first()).toHaveAttribute('data-rendered', 'true', SLOW);
}

test.describe('Watermerk', () => {
  test('bij Bewerken aangezet: meteen op de pagina’s, en in de download op de gekozen pagina’s', async ({
    page,
  }) => {
    await openEdit(page, 3);
    await page.getByLabel(w.on).check();
    await expect(marks(page)).toHaveCount(3);
    await expect(marks(page).first()).toHaveText('CONCEPT');

    await page.getByRole('radio', { name: w.range }).check();
    await page.getByLabel(w.rangeLabel).fill('1, 3');
    await expect(marks(page)).toHaveCount(2);
    await expect(pages(page).nth(1).locator('.annotate-watermark')).toHaveCount(0);

    const text = await textOf(await download(page));
    expect(text.map((line) => line.includes('CONCEPT'))).toEqual([true, false, true]);
  });

  test('het voorbeeld staat schuin over de pagina en houdt het tekenen niet tegen', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page, 1);
    await page.getByLabel(w.on).check();
    const frame = (await pages(page).first().boundingBox())!;
    const mark = (await marks(page).first().boundingBox())!;
    // Het gedraaide vlak ligt midden op de pagina en beslaat een groot deel ervan.
    expect(Math.abs(mark.x + mark.width / 2 - (frame.x + frame.width / 2))).toBeLessThan(3);
    expect(Math.abs(mark.y + mark.height / 2 - (frame.y + frame.height / 2))).toBeLessThan(3);
    expect(mark.width).toBeGreaterThan(frame.width * 0.6);
    expect(mark.height).toBeGreaterThan(frame.height * 0.5);
    // Een rechthoek dwars door het watermerk heen tekenen gaat gewoon.
    await page
      .getByRole('toolbar', { name: nl.edit.toolbar })
      .getByRole('button', { name: nl.edit.rect, exact: true })
      .click();
    await dragAcrossMiddle(page);
    await expect(page.locator('[data-annotation]')).toHaveCount(1);
  });

  test('met een redactievak: die pagina wordt een afbeelding zonder tekst, de andere houden het watermerk', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Precies slepen op de pagina: desktop');
    await openEdit(page, 2);
    await page.getByLabel(w.on).check();
    await page.getByRole('navigation').getByRole('link', { name: nl.tasks.redact.title }).click();
    await expect(pages(page).first()).toHaveAttribute('data-rendered', 'true', SLOW);
    // Ook bij Redigeren zie je het watermerk (het gaat mee), maar je stelt het daar niet in.
    await expect(marks(page)).toHaveCount(2);
    await expect(page.getByLabel(w.on)).toHaveCount(0);
    await page.getByRole('button', { name: nl.redact.redact, exact: true }).click();
    await dragAcrossMiddle(page);
    await expect(page.locator('[data-annotation]')).toHaveCount(1);

    const text = await textOf(await download(page));
    expect(text[0]!.trim()).toBe('');
    expect(text[1]).toContain('CONCEPT');
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`toegankelijk in het ${theme === 'light' ? 'lichte' : 'donkere'} thema, ook met een melding`, async ({
      page,
    }) => {
      await openEdit(page, 2, theme);
      await page.getByLabel(w.on).check();
      await page.getByRole('radio', { name: w.range }).check();
      await page.getByLabel(w.rangeLabel).fill('9');
      await expect(page.getByRole('alert')).toContainText(w.notApplied);
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      expect(
        result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`),
      ).toEqual([]);
    });
  }
});
