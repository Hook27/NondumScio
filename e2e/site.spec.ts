import { expect, test } from '@playwright/test';
import { ROUTES, messages, openPage, url } from './helpers';

test.describe('de site als geheel', () => {
  test('geeft op geen enkele pagina een fout in de console', async ({ page }) => {
    const problemen: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') problemen.push(`console: ${message.text()}`);
    });
    page.on('pageerror', (error) => problemen.push(`fout: ${error.message}`));

    await openPage(page, '/', { lang: 'nl' });
    for (const route of ROUTES) {
      await page.goto(url(route));
      await expect(page.locator('h1')).toBeVisible();
    }
    expect(problemen).toEqual([]);
  });

  test('past op het scherm: geen horizontaal scrollen', async ({ page }) => {
    for (const route of ROUTES) {
      await openPage(page, route, { lang: 'nl' });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `breedte-overschot op ${route}`).toBeLessThanOrEqual(0);
    }
  });

  test('toont onder de naam dat bestanden nooit geüpload worden, in klein lettertype', async ({
    page,
    isMobile,
  }) => {
    await openPage(page, '/', { lang: 'nl' });
    const note = page.locator('.site-header .brand__privacy');
    await expect(note).toHaveText(messages.nl.privacyNote);
    await expect(note).toBeVisible();
    const size = await note.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size).toBeLessThanOrEqual(13);
    // Op de computer staat de ondertitel erboven; op een telefoon alleen de belofte (compacte kop).
    const tagline = page.locator('.site-header .brand__tagline');
    if (isMobile) await expect(tagline).toBeHidden();
    else await expect(tagline).toHaveText(`${messages.nl.tagline}.`);
    // Er is geen voettekst meer.
    await expect(page.locator('footer')).toHaveCount(0);

    await openPage(page, '/', { lang: 'en' });
    await expect(note).toHaveText(messages.en.privacyNote);
  });

  test('toont linksboven, naast de naam, een rustig versienummer', async ({ page }) => {
    await openPage(page, '/', { lang: 'nl' });
    const version = page.locator('.site-header .version');
    // In de lokale en testbuild is dat "dev"; in de echte site "PR.NNN".
    await expect(version).toHaveText(/^(dev|PR\.\d{3,}|[0-9a-f]{7})$/);

    const box = (await version.boundingBox())!;
    const name = (await page.getByRole('link', { name: messages.nl.appName }).boundingBox())!;
    expect(box.x).toBeGreaterThan(name.x + name.width - 1);
    expect(box.x).toBeLessThan(name.x + name.width + 40);
    expect(box.y).toBeLessThan(name.y + name.height);
    expect(box.y + box.height).toBeGreaterThan(name.y);
    // Kleiner dan de naam en in de gedempte kleur.
    const style = await version.evaluate((el) => ({
      size: parseFloat(getComputedStyle(el).fontSize),
      color: getComputedStyle(el).color,
    }));
    const muted = await page
      .locator('.site-header .brand__lines')
      .evaluate((el) => getComputedStyle(el).color);
    expect(style.size).toBeLessThanOrEqual(12);
    expect(style.color).toBe(muted);
  });

  test('op de computer blijft de bovenbalk in beeld als de pagina scrolt', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Op een telefoon scrollen alleen de blokjes; de kop staat daar al vast');
    // Een laag venster, zodat de startpagina en Geavanceerd als geheel moeten scrollen.
    await page.setViewportSize({ width: 1280, height: 480 });
    for (const route of ['/', '/#/advanced']) {
      await openPage(page, route, { lang: 'nl' });
      const header = page.locator('.site-header');
      const scrolled = await page.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        return window.scrollY;
      });
      expect(scrolled, `de pagina ${route} scrolt`).toBeGreaterThan(0);
      await expect
        .poll(async () => (await header.boundingBox())!.y, { message: `kop op ${route}` })
        .toBe(0);
      await expect(page.getByRole('navigation', { name: messages.nl.mainMenu })).toBeInViewport();
      // Menu, taal en thema op één regel: de balk is niet hoger dan de naam met twee regels eronder.
      expect((await header.boundingBox())!.height).toBeLessThan(90);
    }
  });

  test('heeft een eigen favicon', async ({ page, request }) => {
    await openPage(page, '/', { lang: 'nl' });
    const href = await page.locator('link[rel="icon"]').getAttribute('href');
    expect(href).toContain('favicon.svg');

    const response = await request.get(new URL('favicon.svg', page.url()).href);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('svg');
    expect(await response.text()).toContain('<svg');
  });

  test('heeft favicon.ico en robots.txt voor browsers en zoekmachines die erom vragen', async ({
    page,
    request,
  }) => {
    await openPage(page, '/', { lang: 'nl' });

    // Een echt .ico-bestand (kop 00 00 01 00) met twee formaten: 16 en 32 pixels.
    const ico = await request.get(new URL('favicon.ico', page.url()).href);
    expect(ico.status()).toBe(200);
    const bytes = await ico.body();
    expect([...bytes.subarray(0, 4)]).toEqual([0, 0, 1, 0]);
    expect(bytes.readUInt16LE(4)).toBe(2);
    expect([bytes[6], bytes[22]]).toEqual([16, 32]);

    // Alles mag geïndexeerd worden. De PR-voorbeelden staan op een eigen adres
    // (preview.nondumsc.io), dat de server zelf op noindex zet.
    const robots = await request.get(new URL('robots.txt', page.url()).href);
    expect(robots.status()).toBe(200);
    expect((await robots.text()).split('\n')).toEqual(['User-agent: *', 'Allow: /', '']);
  });
});
