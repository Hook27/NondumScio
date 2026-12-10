import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unsavedSources } from '../lib/unsavedWarning';
import { RowProfiles, toStrip } from './analysis';
import {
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
  setOption,
  undo,
  type ClipImage,
} from './store';
import { fakeImage, lines } from './testImage';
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
} satisfies ClipImage;

function open() {
  const img = fakeImage(W, { text: lines(0, H) });
  openTestImage(image, new RowProfiles(img.read, H));
}

const box = (id: number, x: number, y: number, w: number, h: number): Box => ({ id, x, y, w, h });

beforeEach(() => {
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
