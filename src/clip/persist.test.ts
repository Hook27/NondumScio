import { describe, expect, it } from 'vitest';
import { limitedStorage } from '../lib/testStorage';
import {
  forgetOldestProject,
  INDEX_KEY,
  loadAutosave,
  loadMoreOpen,
  loadOptions,
  MAX_PROJECTS,
  OPTIONS_KEY,
  PROJECT_PREFIX,
  saveAutosave,
  saveMoreOpen,
  saveOptions,
} from './persist';
import { makeProject, type ProjectData } from './project';
import { DEFAULT_OPTIONS } from './store';

const project = (sha: string, boxes = 1, extra = ''): ProjectData =>
  makeProject(
    {
      boxes: Array.from({ length: boxes }, (_, i) => ({ id: i + 1, x: 0, y: i, w: 10, h: 10 })),
      cuts: [],
      autoCuts: true,
    },
    DEFAULT_OPTIONS,
    { url: '', date: '', note: extra },
    { name: `${sha}.png`, size: 1, W: 100, H: 100, sha },
    new Date(0),
  );

const index = (storage: ReturnType<typeof limitedStorage>) =>
  JSON.parse(storage.getItem(INDEX_KEY) ?? '[]') as string[];

describe('keuzes onthouden', () => {
  it('bewaart en leest de keuzes; de rest blijft standaard', () => {
    const storage = limitedStorage();
    const options = {
      ...DEFAULT_OPTIONS,
      ratio: 0.7071,
      mode: 'many' as const,
      caption: true,
      format: 'pdf' as const,
      ocr: true,
    };
    expect(saveOptions(options, storage)).toBe(true);
    expect(loadOptions(DEFAULT_OPTIONS, storage)).toEqual(options);
    // Geen URL, notitie of datum: die horen bij één screenshot.
    expect(storage.getItem(OPTIONS_KEY)).not.toMatch(/url|note|date/);
  });

  it('niets of iets kapots bewaard: de standaardkeuzes', () => {
    expect(loadOptions(DEFAULT_OPTIONS, limitedStorage())).toEqual(DEFAULT_OPTIONS);
    expect(
      loadOptions(DEFAULT_OPTIONS, limitedStorage(Infinity, { [OPTIONS_KEY]: '{kapot' })),
    ).toEqual(DEFAULT_OPTIONS);
    expect(loadOptions(DEFAULT_OPTIONS, null)).toEqual(DEFAULT_OPTIONS);
  });

  it('opslag vol: bewaarde screenshots maken plaats voor de keuzes', () => {
    const storage = limitedStorage();
    saveAutosave('a', project('a', 20), storage);
    const full = storage.data.get(PROJECT_PREFIX + 'a')!.length + 200;
    const tight = limitedStorage(full, Object.fromEntries(storage.data));
    expect(saveOptions({ ...DEFAULT_OPTIONS, cols: 7 }, tight)).toBe(true);
    expect(tight.getItem(PROJECT_PREFIX + 'a')).toBeNull();
  });
});

describe('automatisch bewaren per screenshot', () => {
  it('bewaart, leest terug en haalt weg zonder kaders', () => {
    const storage = limitedStorage();
    expect(saveAutosave('a', project('a'), storage)).toBe(true);
    expect(loadAutosave('a', storage)?.boxes).toHaveLength(1);
    expect(index(storage)).toEqual(['a']);
    expect(saveAutosave('a', project('a', 0), storage)).toBe(true);
    expect(loadAutosave('a', storage)).toBeNull();
    expect(index(storage)).toEqual([]);
  });

  it('het laatst bewaarde komt achteraan; boven de grens gaat de oudste weg', () => {
    const storage = limitedStorage();
    for (let i = 0; i < MAX_PROJECTS; i++) saveAutosave(`s${i}`, project(`s${i}`), storage);
    saveAutosave('s0', project('s0'), storage);
    expect(index(storage).at(-1)).toBe('s0');
    saveAutosave('nieuw', project('nieuw'), storage);
    expect(index(storage)).toHaveLength(MAX_PROJECTS);
    // s1 was nu de oudste (s0 is net opnieuw bewaard).
    expect(loadAutosave('s1', storage)).toBeNull();
    expect(loadAutosave('s0', storage)).not.toBeNull();
  });

  it('opslag vol: eerst de oudste screenshots weg, niet de huidige', () => {
    const storage = limitedStorage();
    saveAutosave('a', project('a', 5), storage);
    saveAutosave('b', project('b', 5), storage);
    const limit = [...storage.data].reduce((n, [k, v]) => n + k.length + v.length, 0) + 300;
    const tight = limitedStorage(limit, Object.fromEntries(storage.data));
    expect(saveAutosave('c', project('c', 5), tight)).toBe(true);
    expect(loadAutosave('a', tight)).toBeNull();
    expect(loadAutosave('c', tight)).not.toBeNull();
    expect(index(tight)).not.toContain('a');
  });

  it('past het echt niet, dan: niet gelukt', () => {
    const tight = limitedStorage(50);
    expect(saveAutosave('a', project('a', 50), tight)).toBe(false);
    expect(forgetOldestProject(tight)).toBe(false);
  });

  it('iets kapots of iets anders onder de sleutel telt niet als bewaard werk', () => {
    const storage = limitedStorage(Infinity, {
      [PROJECT_PREFIX + 'x']: '{kapot',
      [PROJECT_PREFIX + 'y']: '{"app":"iets"}',
    });
    expect(loadAutosave('x', storage)).toBeNull();
    expect(loadAutosave('y', storage)).toBeNull();
  });
});

describe('Meer instellingen', () => {
  it('staat standaard dicht, en onthoudt open en dicht', () => {
    const storage = limitedStorage();
    expect(loadMoreOpen(storage)).toBe(false);
    saveMoreOpen(true, storage);
    expect(loadMoreOpen(storage)).toBe(true);
    saveMoreOpen(false, storage);
    expect(loadMoreOpen(storage)).toBe(false);
    // Zonder opslag: dicht, en geen fout.
    saveMoreOpen(true, null);
    expect(loadMoreOpen(null)).toBe(false);
  });
});
