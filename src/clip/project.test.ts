import { describe, expect, it } from 'vitest';
import {
  makeProject,
  optionsFromProject,
  parseProject,
  projectMismatch,
  sourceFromProject,
  workFromProject,
  type ProjectData,
} from './project';
import { DEFAULT_OPTIONS } from './store';
import type { ClipOptions } from './types';

/** Een project zoals de losse pagina-knipper.html het opslaat (zie de beschrijving, §5). */
const ORIGINAL = `{
 "app": "pagina-knipper",
 "versie": 1,
 "opgeslagen": "2026-11-14T20:12:00.000Z",
 "bron": { "naam": "screencapture-ad-nl-2026-11-14-19_12_52.png", "grootte": 19136512, "W": 2736, "H": 22434, "sha256": "abc123" },
 "boxes": [{ "id": 1, "x": 360, "y": 820, "w": 1392, "h": 2479 }, { "id": 3, "x": 360, "y": 4000, "w": 1392, "h": 900 }],
 "cuts": [{ "id": 5, "b": 1, "sy": 2500 }],
 "autoCuts": false,
 "opts": {
  "ratio": "0.7071", "exactRatio": true, "colsAuto": false, "cols": 4, "mode": "meer", "perImg": 2,
  "gapCol": 20, "margin": 10, "gapBox": 8, "snap": false, "trimTop": false, "fmt": "jpeg", "q": 80,
  "scale": "0.5", "caption": true, "capName": true,
  "url": "https://www.ad.nl/a", "note": "dossier 7", "date": "2026-11-14", "outname": "ad-nl"
 }
}`;

const IMAGE = { name: 'shot.png', size: 1000, W: 2736, H: 22434, sha: 'abc123' };

describe('projectbestand', () => {
  it('leest een project van de losse tool', () => {
    const project = parseProject(ORIGINAL) as ProjectData;
    expect(project.app).toBe('pagina-knipper');
    expect(optionsFromProject(project.opts)).toEqual({
      ratio: 0.7071,
      exactRatio: true,
      colsAuto: false,
      cols: 4,
      mode: 'many',
      perImg: 2,
      gapCol: 20,
      margin: 10,
      gapBox: 8,
      snap: false,
      trimTop: false,
      format: 'jpeg',
      quality: 80,
      scale: 0.5,
      caption: true,
      captionFileName: true,
    });
    expect(sourceFromProject(project.opts)).toEqual({
      url: 'https://www.ad.nl/a',
      note: 'dossier 7',
      date: '2026-11-14',
    });
    const work = workFromProject(project, 2736, 22434, 1);
    expect(work.boxes).toHaveLength(2);
    expect(work.cuts).toEqual([{ id: 5, b: 1, sy: 2500 }]);
    expect(work.autoCuts).toBe(false);
    expect(work.nextId).toBe(6);
  });

  it('schrijft hetzelfde formaat; heen en terug blijft alles gelijk', () => {
    const options: ClipOptions = {
      ...DEFAULT_OPTIONS,
      ratio: 1.7778,
      mode: 'many',
      perImg: 4,
      format: 'webp',
      quality: 70,
      scale: 0.3333,
      exactRatio: true,
      caption: true,
      captionFileName: true,
    };
    const project = makeProject(
      {
        boxes: [{ id: 2, x: 1, y: 2, w: 3, h: 4 }],
        cuts: [{ id: 9, b: 2, sy: 3 }],
        autoCuts: true,
      },
      options,
      { url: 'u', date: '2026-01-02', note: 'n' },
      IMAGE,
      new Date('2026-12-10T12:00:00Z'),
    );
    expect(project).toMatchObject({
      app: 'pagina-knipper',
      versie: 1,
      opgeslagen: '2026-12-10T12:00:00.000Z',
      bron: { naam: 'shot.png', grootte: 1000, W: 2736, H: 22434, sha256: 'abc123' },
      opts: { ratio: '1.7778', mode: 'meer', fmt: 'webp', q: 70, scale: '0.3333', capName: true },
    });
    const again = parseProject(JSON.stringify(project)) as ProjectData;
    expect({ ...DEFAULT_OPTIONS, ...optionsFromProject(again.opts) }).toEqual(options);
    expect(sourceFromProject(again.opts)).toEqual({ url: 'u', date: '2026-01-02', note: 'n' });
  });

  it('PDF: voor de losse tool staat er PNG, met een eigen sleutel voor de app', () => {
    const project = makeProject(
      { boxes: [], cuts: [], autoCuts: true },
      { ...DEFAULT_OPTIONS, format: 'pdf', ocr: true },
      { url: '', date: '', note: '' },
      IMAGE,
      new Date(0),
    );
    expect(project.opts.fmt).toBe('png');
    expect(project.opts.pdf).toBe(true);
    expect(optionsFromProject(project.opts).format).toBe('pdf');
    expect(project.opts.ocr).toBe(true);
    expect(optionsFromProject(project.opts).ocr).toBe(true);
    // Zonder die sleutel (zoals de losse tool opslaat): gewoon PNG.
    expect(optionsFromProject({ ...project.opts, pdf: undefined }).format).toBe('png');
  });

  it('meldt wat er mis is', () => {
    expect(parseProject('{kapot')).toBe('json');
    expect(parseProject('{"app":"iets anders","boxes":[]}')).toBe('notProject');
    expect(parseProject('[]')).toBe('notProject');
  });

  it('ziet of het project bij de screenshot past', () => {
    const project = parseProject(ORIGINAL) as ProjectData;
    expect(projectMismatch(project, IMAGE)).toBeNull();
    expect(projectMismatch(project, { ...IMAGE, W: 1000 })).toBe('size');
    expect(projectMismatch(project, { ...IMAGE, sha: 'anders' })).toBe('sha');
    // Nog geen SHA bekend: alleen de maat telt.
    expect(projectMismatch(project, { ...IMAGE, sha: null })).toBeNull();
  });

  it('negeert keuzes van het verkeerde soort en begrenst getallen', () => {
    expect(
      optionsFromProject({ ratio: 1.41, cols: 999, q: 5, fmt: 'gif', mode: 'veel', snap: 'ja' }),
    ).toEqual({ cols: 60, quality: 40 });
    expect(optionsFromProject(null)).toEqual({});
  });

  it('kaders die niet in de screenshot passen vallen weg', () => {
    const project = parseProject(ORIGINAL) as ProjectData;
    const work = workFromProject(project, 2000, 3500, 1);
    expect(work.boxes.map((b) => b.id)).toEqual([1]);
    // Kader 1 loopt tot x = 1752: te breed voor 1700.
    expect(workFromProject(project, 1700, 22434, 1).boxes).toEqual([]);
    const bad = {
      ...project,
      boxes: [{ id: 1, x: 'a', y: 0, w: 5, h: 5 }],
    } as unknown as ProjectData;
    expect(workFromProject(bad, 100, 100, 1).boxes).toEqual([]);
  });
});
