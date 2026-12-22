// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../i18n/LanguageContext';
import { ClipViewer } from './ClipViewer';
import {
  commit,
  getClipState,
  openTestImage,
  resetClip,
  setClipStorage,
  setOption,
  setView,
  type ClipImage,
  type Tool,
} from './store';
import { fakeImage, lines } from './testImage';

/**
 * Slepen in het beeld van Webpagina knippen, met muis en vingers. In jsdom staat alles op (0, 0);
 * met zoom 1 is een plek op het scherm dus gelijk aan de bronpixel.
 */
const W = 1000;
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

const stage = () => document.querySelector('.clip-stage')!;
const viewport = () => screen.getByTestId('clip-viewport');
/** De kaders als [x, y, breedte, hoogte]. */
const boxes = () => getClipState().boxes.map((b) => [b.x, b.y, b.w, b.h]);
const cutsAt = () => getClipState().cuts.map((cut) => cut.sy);
/** Een kader dat er al staat, zonder automatische knippen. */
const givenBox = () =>
  act(() =>
    commit({
      boxes: [{ id: 1, x: 100, y: 100, w: 400, h: 3000 }],
      autoCuts: false,
      nextId: 2,
    }),
  );
const choose = (tool: Tool) => act(() => setView({ tool }));

type Extra = { button?: number; buttons?: number; altKey?: boolean };
/** Een vinger op het beeld; elke aanraking heeft een eigen nummer, zoals in een echte browser. */
function pointer(pointerId: number, pointerType: 'touch' | 'mouse' = 'touch') {
  const event = (x: number, y: number, extra: Extra) => ({
    pointerId,
    pointerType,
    isPrimary: pointerType === 'mouse' || pointerId === 1,
    button: 0,
    buttons: 1,
    clientX: x,
    clientY: y,
    ...extra,
  });
  return {
    down: (x: number, y: number, extra: Extra = {}) =>
      fireEvent.pointerDown(stage(), event(x, y, extra)),
    move: (x: number, y: number, extra: Extra = {}) =>
      fireEvent.pointerMove(stage(), event(x, y, extra)),
    up: (x: number, y: number) => fireEvent.pointerUp(stage(), event(x, y, { buttons: 0 })),
    cancel: () => fireEvent.pointerCancel(stage(), event(0, 0, { buttons: 0 })),
    lose: () => fireEvent.lostPointerCapture(stage(), event(0, 0, { buttons: 0 })),
    leave: () => fireEvent.pointerLeave(stage(), event(0, 0, { buttons: 0 })),
  };
}

beforeEach(() => {
  setClipStorage(null);
  resetClip();
  openTestImage(image, fakeImage(W, { text: lines(0, H) }).read);
  setOption('autoTrim', false);
  render(
    <LanguageProvider initial="nl">
      <ClipViewer image={image} onSave={vi.fn()} />
    </LanguageProvider>,
  );
  act(() => setView({ zoom: 1 }));
});
afterEach(() => {
  cleanup();
  resetClip();
});

describe('Webpagina knippen: slepen met meer vingers', () => {
  it('kader: alleen de eerste vinger tekent, ook als de tweede eerder omhoog gaat', () => {
    const [first, second] = [pointer(1), pointer(2)];
    first.down(100, 100);
    first.move(200, 300);
    second.down(700, 2000);
    second.move(750, 2500);
    expect(boxes()).toEqual([]);
    second.up(750, 2500);
    expect(boxes()).toEqual([]);

    first.move(300, 400);
    first.up(300, 400);
    expect(boxes()).toEqual([[100, 100, 200, 300]]);
  });

  it('kader: de laatste beweging van een andere vinger telt niet bij het loslaten', () => {
    const [first, second] = [pointer(1), pointer(2)];
    first.down(100, 100);
    second.down(700, 2000);
    first.move(300, 400);
    second.move(750, 2500);
    first.up(300, 400);
    expect(boxes()).toEqual([[100, 100, 200, 300]]);
    // De tweede ligt er nog: die begint daarna niet zelf, ook niet bij het loslaten.
    second.move(800, 3000);
    second.up(800, 3000);
    expect(boxes()).toHaveLength(1);
  });

  it.each(['cancel', 'lose'] as const)(
    'een andere vinger die wegvalt (%s) maakt het slepen niet af',
    (how) => {
      const [first, second] = [pointer(1), pointer(2)];
      first.down(100, 100);
      first.move(300, 400);
      second[how]();
      expect(boxes()).toEqual([]);
      first.move(400, 600);
      first.up(400, 600);
      expect(boxes()).toEqual([[100, 100, 300, 500]]);
    },
  );

  it('na het loslaten of afbreken van de eerste kan een nieuwe vinger weer slepen', () => {
    const first = pointer(1);
    first.down(100, 100);
    first.move(300, 400);
    first.up(300, 400);
    const next = pointer(3);
    next.down(500, 1000);
    next.move(700, 1400);
    next.cancel();
    const last = pointer(4);
    last.down(100, 2000);
    last.move(400, 2300);
    last.up(400, 2300);
    expect(boxes()).toEqual([
      [100, 100, 200, 300],
      [500, 1000, 200, 400],
      [100, 2000, 300, 300],
    ]);
  });

  it('een kader verschuiven en vergroten: de tweede vinger stoort niet', () => {
    givenBox();
    const [first, second] = [pointer(1), pointer(2)];
    first.down(300, 1000);
    second.down(120, 110);
    second.move(800, 5000);
    first.move(350, 1100);
    second.up(800, 5000);
    first.up(350, 1100);
    expect(boxes()).toEqual([[150, 200, 400, 3000]]);
    expect(getClipState().undo).toHaveLength(1);

    // De hoek rechtsonder.
    first.down(550, 3200);
    second.down(300, 1000);
    first.move(600, 3300);
    second.move(100, 900);
    first.up(600, 3300);
    expect(boxes()).toEqual([[150, 200, 450, 3100]]);
  });

  it('strook weglaten: alleen de strook van de eerste vinger gaat eruit', () => {
    givenBox();
    choose('cutOut');
    const [first, second] = [pointer(1), pointer(2)];
    first.down(200, 1000);
    first.move(300, 1200);
    second.down(200, 2000);
    second.move(300, 2500);
    first.up(300, 1200);
    second.up(300, 2500);
    expect(boxes()).toEqual([
      [100, 100, 400, 900],
      [100, 1200, 400, 1900],
    ]);
  });

  it('knip: een tweede vinger zet er tijdens het slepen geen knip bij', () => {
    setOption('snap', false);
    givenBox();
    choose('cut');
    const [first, second] = [pointer(1), pointer(2)];
    first.down(300, 1000);
    second.down(300, 2000);
    first.move(300, 1100);
    second.move(300, 2200);
    second.up(300, 2200);
    first.up(300, 1100);
    expect(cutsAt()).toEqual([1100]);
  });

  it('hand: het beeld volgt alleen de eerste vinger', () => {
    choose('hand');
    viewport().scrollTop = 1000;
    const [first, second] = [pointer(1), pointer(2)];
    first.down(300, 500);
    second.down(300, 900);
    first.move(300, 450);
    second.move(300, 100);
    first.up(300, 450);
    expect(viewport().scrollTop).toBe(1050);
  });

  it('de coördinaten in beeld blijven bij de vinger die sleept', () => {
    const [first, second] = [pointer(1), pointer(2)];
    first.down(100, 100);
    first.move(300, 400);
    const shown = () => screen.getByTestId('clip-coords').textContent;
    const before = shown();
    expect(before).toContain('300');
    second.down(700, 2000);
    second.move(750, 2500);
    second.leave();
    expect(shown()).toBe(before);
    first.up(300, 400);
    first.leave();
    expect(screen.queryByTestId('clip-coords')).toBeNull();
  });
});

describe('Webpagina knippen: slepen met de muis', () => {
  const mouse = pointer(1, 'mouse');

  it('schuiven met de middelste knop, en met de spatiebalk', () => {
    viewport().scrollTop = 1000;
    mouse.down(300, 500, { button: 1, buttons: 4 });
    mouse.move(300, 400, { buttons: 4 });
    mouse.up(300, 400);
    expect(viewport().scrollTop).toBe(1100);

    fireEvent.keyDown(viewport(), { key: ' ' });
    mouse.down(300, 500);
    mouse.move(300, 450);
    mouse.up(300, 450);
    fireEvent.keyUp(viewport(), { key: ' ' });
    expect(viewport().scrollTop).toBe(1150);
    expect(boxes()).toEqual([]);
  });

  it('een knip met Alt komt precies waar je loslaat, anders op een witregel', () => {
    givenBox();
    choose('cut');
    mouse.down(300, 1010);
    mouse.move(300, 1100, { altKey: true });
    mouse.up(300, 1100);
    expect(cutsAt()).toEqual([1100]);
    mouse.down(300, 1100);
    mouse.move(300, 1190);
    mouse.up(300, 1190);
    // Tussen twee regels van 20 px met 10 px wit: 1190 ligt op een regel, de knip niet.
    expect(cutsAt()[0]! % 30).toBeGreaterThanOrEqual(20);
  });
});
