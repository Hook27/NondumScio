import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { limitedStorage } from '../lib/testStorage';
import { unsavedSources } from '../lib/unsavedWarning';
import { toStrip } from './analysis';
import {
  addDrawnBox,
  applyPdfAdvice,
  closeImage,
  commit,
  currentLayout,
  currentStrip,
  getClipState,
  live,
  markSaved,
  openTestImage,
  redo,
  resetClip,
  answerMismatch,
  currentProject,
  flushAutosave,
  loadRememberedOptions,
  openProjectFile,
  setClipStorage,
  setOption,
  setSource,
  trimBoxes,
  undo,
  type ClipImage,
} from './store';
import { fakeImage, lines, paintedImage } from './testImage';
import type { Box } from './types';

const W = 400;
const H = 6000;
const image = {
  el: {} as HTMLImageElement,
  url: 'blob:test',
  W,
  H,
  name: 'test.png',
  size: 1000,
  sha: null,
} satisfies ClipImage;

function open() {
  const img = fakeImage(W, { text: lines(0, H) });
  openTestImage(image, img.read);
}

const box = (id: number, x: number, y: number, w: number, h: number): Box => ({ id, x, y, w, h });

beforeEach(() => {
  setClipStorage(limitedStorage());
  // resetClip trekt de object-URL in; in de test bestaat die niet.
  globalThis.URL.revokeObjectURL = () => {};
  resetClip();
  open();
});

afterEach(() => resetClip());

describe('de toestand van Webpagina knippen', () => {
  it('een kader geeft vanzelf knippen op witregels', () => {
    commit({ boxes: [box(1, 0, 0, W, H)], nextId: 2 }, { before: getClipState() });
    const s = getClipState();
    expect(s.cuts.length).toBeGreaterThan(1);
    const strip = currentStrip()!;
    for (const cut of s.cuts) expect(strip.blank[toStrip(strip, cut)!]).toBe(1);
    expect(currentLayout()!.cols).toHaveLength(s.cuts.length + 1);
    // De ids van de knippen zijn nieuw.
    expect(s.nextId).toBe(2 + s.cuts.length);
  });

  it('ongedaan maken en opnieuw', () => {
    commit({ boxes: [box(1, 0, 0, W, H)], nextId: 2 }, { before: getClipState() });
    commit({ boxes: [] }, { before: getClipState() });
    expect(getClipState().boxes).toEqual([]);
    undo();
    expect(getClipState().boxes).toHaveLength(1);
    expect(getClipState().message.key).toBe('undone');
    undo();
    expect(getClipState().boxes).toEqual([]);
    expect(getClipState().undo).toEqual([]);
    redo();
    redo();
    expect(getClipState().boxes).toEqual([]);
    expect(getClipState().redo).toEqual([]);
  });

  it('zelf een knip zetten zet automatisch uit; een andere verhouding zet het weer aan', () => {
    commit({ boxes: [box(1, 0, 0, W, H)], nextId: 2 }, { before: getClipState() });
    commit({ cuts: [{ id: 50, b: 1, sy: 3015 }], autoCuts: false }, { before: getClipState() });
    expect(getClipState().cuts).toEqual([{ id: 50, b: 1, sy: 3015 }]);
    setOption('gapCol', 10);
    expect(getClipState().autoCuts).toBe(false);
    setOption('ratio', 0.7071);
    expect(getClipState().autoCuts).toBe(true);
    expect(getClipState().cuts.map((c) => c.id)).not.toContain(50);
    // Dat terugzetten is één stap om ongedaan te maken.
    undo();
    expect(getClipState().cuts).toEqual([{ id: 50, b: 1, sy: 3015 }]);
  });

  it('een eigen aantal kolommen zet automatisch tellen uit', () => {
    commit({ boxes: [box(1, 0, 0, W, H)], nextId: 2 }, { before: getClipState() });
    setOption('cols', 2);
    expect(getClipState().options.colsAuto).toBe(false);
    expect(getClipState().cuts).toHaveLength(1);
  });

  it('knippen die buiten hun kader vallen, verdwijnen', () => {
    commit(
      { boxes: [box(1, 0, 0, W, 3000)], cuts: [{ id: 9, b: 1, sy: 2000 }], autoCuts: false },
      { before: getClipState() },
    );
    commit({ boxes: [box(1, 0, 0, W, 1000)] }, { before: getClipState() });
    expect(getClipState().cuts).toEqual([]);
  });

  it('slepen toont live, en het loslaten is één stap om ongedaan te maken', () => {
    commit(
      { boxes: [box(1, 0, 0, W, 3000)], autoCuts: false, nextId: 2 },
      { before: getClipState() },
    );
    const before = getClipState();
    live({ boxes: [box(1, 0, 100, W, 3000)] });
    live({ boxes: [box(1, 0, 200, W, 3000)] });
    commit({}, { before });
    expect(getClipState().boxes[0]!.y).toBe(200);
    undo();
    expect(getClipState().boxes[0]!.y).toBe(0);
  });

  it('meldt niet-opgeslagen werk, tot het opgeslagen of gesloten is', () => {
    expect(unsavedSources()).not.toContain('clip');
    commit({ boxes: [box(1, 0, 0, W, H)], nextId: 2 }, { before: getClipState() });
    expect(unsavedSources()).toContain('clip');
    markSaved();
    expect(unsavedSources()).not.toContain('clip');
    setOption('margin', 10);
    expect(unsavedSources()).toContain('clip');
    closeImage();
    expect(unsavedSources()).not.toContain('clip');
    expect(getClipState().image).toBeNull();
    // De keuzes blijven na sluiten.
    expect(getClipState().options.margin).toBe(10);
  });

  it('een gekozen kader dat verdwijnt, is niet meer gekozen', () => {
    commit({ boxes: [box(1, 0, 0, W, H)], sel: 1, nextId: 2 }, { before: getClipState() });
    commit({ boxes: [] }, { before: getClipState() });
    expect(getClipState().sel).toBeNull();
  });
});

describe('stap 2: bijsnijden en bronvermelding', () => {
  /** Grijs met een witte kaart (100–300 × 100–5900) en tekst (120–280). */
  const page = paintedImage((x, y) => {
    if (x < 100 || x >= 300 || y < 100 || y >= 5900) return [233, 236, 239];
    return x >= 120 && x < 280 && y >= 150 && y < 5850 && y % 30 < 16
      ? [20, 20, 20]
      : [255, 255, 255];
  });

  function openPage(name = 'screencapture-www-ad-nl-x-2026-11-14-19_12_52.png') {
    resetClip();
    openTestImage({ ...image, name }, page);
  }

  it('snijdt alleen het gekozen kader bij, of alle kaders; ongedaan maken kan', () => {
    openPage();
    commit(
      { boxes: [box(1, 0, 0, W, 3000), box(2, 0, 3000, W, 3000)], sel: 2, nextId: 3 },
      { before: getClipState() },
    );
    trimBoxes();
    let s = getClipState();
    expect(s.boxes[0]).toEqual(box(1, 0, 0, W, 3000));
    expect(s.boxes[1]!.x).toBeGreaterThanOrEqual(112);
    expect(s.message).toEqual({ key: 'trimmedOne', values: { n: 1 } });
    commit({ sel: null }, {});
    trimBoxes();
    s = getClipState();
    expect(s.boxes[0]!.x).toBeGreaterThanOrEqual(112);
    expect(s.message.key).toBe('trimmedOne');
    trimBoxes();
    expect(getClipState().message.key).toBe('nothingToTrim');
    undo();
    undo();
    expect(getClipState().boxes).toEqual([box(1, 0, 0, W, 3000), box(2, 0, 3000, W, 3000)]);
  });

  it('een nieuw getrokken kader wordt meteen bijgesneden; Ctrl+Z zet de getrokken rand terug', () => {
    openPage();
    const drawn = box(1, 0, 0, W, H);
    addDrawnBox(drawn, getClipState());
    const s = getClipState();
    const trimmed = s.boxes[0]!;
    expect(trimmed.id).toBe(1);
    expect(trimmed.x).toBeGreaterThanOrEqual(112);
    expect(trimmed.x + trimmed.w).toBeLessThanOrEqual(288);
    expect(s.sel).toBe(1);
    expect(s.message).toEqual({
      key: 'boxAddedTrimmed',
      values: { n: 1, w: trimmed.w, h: trimmed.h },
    });
    // De knippen vallen op witregels van het bijgesneden kader.
    const strip = currentStrip()!;
    expect(s.cuts.length).toBeGreaterThan(0);
    for (const cut of s.cuts) expect(strip.blank[toStrip(strip, cut)!]).toBe(1);
    // Twee stappen: eerst de getrokken rand terug, dan het kader weg.
    undo();
    expect(getClipState().boxes).toEqual([drawn]);
    undo();
    expect(getClipState().boxes).toEqual([]);
    redo();
    redo();
    expect(getClipState().boxes).toEqual([trimmed]);
  });

  it('met het vinkje uit, of zonder iets bij te snijden: het kader blijft zoals getrokken', () => {
    openPage();
    setOption('autoTrim', false);
    addDrawnBox(box(1, 0, 0, W, 3000), getClipState());
    expect(getClipState().boxes).toEqual([box(1, 0, 0, W, 3000)]);
    expect(getClipState().message.key).toBe('boxAdded');
    setOption('autoTrim', true);
    // Precies om de tekst (kolom 120–279, rij 3150–4149): niets bij te snijden, één stap.
    const steps = getClipState().undo.length;
    addDrawnBox(box(2, 120, 3150, 160, 1000), getClipState());
    expect(getClipState().boxes).toContainEqual(box(2, 120, 3150, 160, 1000));
    expect(getClipState().message.key).toBe('boxAdded');
    expect(getClipState().undo.length).toBe(steps + 1);
  });

  it('de datum komt uit de bestandsnaam, anders vandaag; URL en notitie beginnen leeg', () => {
    openPage();
    expect(getClipState().source).toEqual({ url: '', note: '', date: '2026-11-14' });
    openPage('foto.png');
    expect(getClipState().source.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(getClipState().source.date).not.toBe('2026-11-14');
  });

  it('velden van de bronvermelding wijzigen telt als werk, als de bronvermelding aan staat', () => {
    openPage();
    commit({ boxes: [box(1, 0, 0, W, H)], nextId: 2 }, { before: getClipState() });
    markSaved();
    setSource({ url: 'https://ad.nl' });
    expect(getClipState().source.url).toBe('https://ad.nl');
    expect(unsavedSources()).not.toContain('clip');
    setOption('caption', true);
    markSaved();
    setSource({ note: 'dossier 12' });
    expect(unsavedSources()).toContain('clip');
  });

  it('met bronvermelding wordt de afbeelding hoger', () => {
    openPage();
    commit({ boxes: [box(1, 0, 0, W, H)], nextId: 2 }, { before: getClipState() });
    const block = { fs: 13, font: '13px mono', lines: ['x'], h: 50 };
    const plain = currentLayout(getClipState(), () => block)!.imgs[0]!;
    setOption('caption', true);
    const withCaption = currentLayout(getClipState(), () => block)!.imgs[0]!;
    expect(withCaption.h).toBe(plain.h + 50);
  });
});

describe('stap 3: bewaren, herstellen en projecten', () => {
  const text = fakeImage(W, { text: lines(0, H) });
  const openSha = (sha: string, size = { W, H }) => {
    resetClip();
    openTestImage({ ...image, ...size, sha }, text.read);
  };
  const projectFile = (content: string) =>
    new File([content], 'werk.knipper.json', { type: 'application/json' });

  it('bewaart het werk per screenshot en zet het terug bij dezelfde screenshot', () => {
    const storage = limitedStorage();
    setClipStorage(storage);
    openSha('aaa');
    commit({ boxes: [box(1, 0, 100, W, 3000)], nextId: 2 }, { before: getClipState() });
    setSource({ note: 'dossier 9' });
    flushAutosave();

    openSha('bbb');
    expect(getClipState().boxes).toEqual([]);

    openSha('aaa');
    const s = getClipState();
    expect(s.boxes).toEqual([box(1, 0, 100, W, 3000)]);
    expect(s.source.note).toBe('dossier 9');
    expect(s.message).toEqual({ key: 'restoredOne', values: { n: 1 } });
    // Ctrl+Z maakt het herstellen ongedaan.
    undo();
    expect(getClipState().boxes).toEqual([]);
  });

  it('zonder kaders wordt het bewaarde werk weggehaald', () => {
    openSha('aaa');
    commit({ boxes: [box(1, 0, 0, W, 100)], nextId: 2 }, { before: getClipState() });
    flushAutosave();
    commit({ boxes: [] }, { before: getClipState() });
    flushAutosave();
    openSha('aaa');
    expect(getClipState().boxes).toEqual([]);
    expect(getClipState().message.key).not.toMatch(/restored/);
  });

  it('onthoudt de keuzes voor een volgende keer', () => {
    const storage = limitedStorage();
    setClipStorage(storage);
    setOption('ratio', 0.7071);
    setOption('caption', true);
    setOption('autoTrim', false);
    // Alleen een voorkeur: niet in een project.
    expect(currentProject()!.opts).not.toHaveProperty('autoTrim');
    resetClip();
    setClipStorage(storage);
    loadRememberedOptions();
    expect(getClipState().options.ratio).toBe(0.7071);
    expect(getClipState().options.caption).toBe(true);
    expect(getClipState().options.autoTrim).toBe(false);
  });

  it('het voorstel bij een te kleine tekst overnemen: meerdere afbeeldingen, en onthouden', () => {
    const storage = limitedStorage();
    setClipStorage(storage);
    commit({ boxes: [box(1, 0, 0, W, H)], nextId: 2 }, { before: getClipState() });
    applyPdfAdvice(2);
    const s = getClipState();
    expect(s.options.mode).toBe('many');
    expect(s.options.perImg).toBe(2);
    expect(s.autoCuts).toBe(true);
    expect(s.message).toEqual({ key: 'adviceOther', values: { n: 2 } });
    expect(currentLayout()!.imgs.every((im) => im.cols.length <= 2)).toBe(true);
    applyPdfAdvice(1);
    expect(getClipState().message).toEqual({ key: 'adviceOne', values: { n: 1 } });
    resetClip();
    setClipStorage(storage);
    loadRememberedOptions();
    expect(getClipState().options.mode).toBe('many');
    expect(getClipState().options.perImg).toBe(1);
  });

  it('een project zonder screenshot wacht tot de screenshot open is', async () => {
    openSha('aaa');
    commit(
      { boxes: [box(1, 0, 0, W, 500), box(2, 0, 600, W, 500)], nextId: 3 },
      { before: getClipState() },
    );
    setOption('exactRatio', true);
    const saved = JSON.stringify(currentProject());
    resetClip();
    await openProjectFile(projectFile(saved));
    expect(getClipState().message).toEqual({ key: 'projectPending', values: { name: 'test.png' } });
    openTestImage({ ...image, sha: 'aaa' }, text.read);
    const s = getClipState();
    expect(s.boxes).toHaveLength(2);
    expect(s.options.exactRatio).toBe(true);
    expect(s.message).toEqual({ key: 'appliedOther', values: { n: 2 } });
  });

  it('een project dat niet past: eerst vragen', async () => {
    openSha('aaa');
    commit({ boxes: [box(1, 0, 0, W, 500)], nextId: 2 }, { before: getClipState() });
    const saved = JSON.stringify(currentProject());

    openSha('ccc', { W, H: H - 1000 });
    await openProjectFile(projectFile(saved));
    expect(getClipState().mismatch?.reason).toBe('size');
    expect(getClipState().boxes).toEqual([]);
    answerMismatch(false);
    expect(getClipState().mismatch).toBeNull();
    expect(getClipState().boxes).toEqual([]);

    openSha('ddd');
    await openProjectFile(projectFile(saved));
    expect(getClipState().mismatch?.reason).toBe('sha');
    answerMismatch(true);
    expect(getClipState().boxes).toHaveLength(1);
  });

  it('meldt een kapot of vreemd bestand', async () => {
    openSha('aaa');
    await openProjectFile(projectFile('{kapot'));
    expect(getClipState().message).toEqual({ key: 'projectJson', warn: true });
    await openProjectFile(projectFile('{"app":"iets"}'));
    expect(getClipState().message).toEqual({ key: 'notProject', warn: true });
  });

  it('volle opslag: een melding, weg zodra het weer lukt', () => {
    const storage = limitedStorage(60);
    setClipStorage(storage);
    openSha('aaa');
    commit({ boxes: [box(1, 0, 0, W, 500)], nextId: 2 }, { before: getClipState() });
    flushAutosave();
    expect(getClipState().storageFull).toBe(true);
    commit({ boxes: [] }, { before: getClipState() });
    flushAutosave();
    expect(getClipState().storageFull).toBe(false);
  });
});
