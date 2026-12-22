import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flakyFile } from '../lib/testFiles';
import { initialPages } from '../pages/plan';
import { readSources } from './save';
import { unlockPdf } from './unlock';

/**
 * De kant van de pagina: de worker is hier nagebootst (Node kent hem niet). Dat qpdf zelf werkt,
 * staat in `qpdf.test.ts`; alles samen in de browser in `e2e/unlock.spec.ts`.
 */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((event: { data: Uint8Array | null }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  got: Uint8Array | null = null;
  transferred: unknown;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(bytes: Uint8Array, transfer: unknown) {
    this.got = bytes;
    this.transferred = transfer;
  }
  terminate() {
    this.terminated = true;
  }
}

const bytes = (text: string) => new TextEncoder().encode(text);
const worker = async () => {
  await vi.waitFor(() => expect(FakeWorker.all.at(-1)?.got).toBeTruthy());
  return FakeWorker.all.at(-1)!;
};

beforeEach(() => {
  FakeWorker.all = [];
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe('unlockPdf', () => {
  it('stuurt de bytes zonder kopie naar de worker, en ruimt die daarna op', async () => {
    const input = bytes('dicht');
    const result = unlockPdf(input);
    const w = await worker();
    expect(w.got).toBe(input);
    expect(w.transferred).toEqual([input.buffer]);
    expect(w.terminated).toBe(false);
    w.onmessage!({ data: bytes('open') });
    expect(await result).toEqual(bytes('open'));
    expect(w.terminated).toBe(true);
  });

  it.each([
    ['qpdf lukt niet', (w: FakeWorker) => w.onmessage!({ data: null })],
    ['de worker start niet of loopt vast', (w: FakeWorker) => w.onerror!()],
    ['het antwoord komt niet door', (w: FakeWorker) => w.onmessageerror!()],
  ])('geeft een fout en ruimt op: %s', async (_, fail) => {
    const result = unlockPdf(bytes('dicht'));
    const w = await worker();
    fail(w);
    await expect(result).rejects.toThrow('kon niet worden verwijderd');
    expect(w.terminated).toBe(true);
  });

  it('Stoppen zet de worker meteen stil', async () => {
    const controller = new AbortController();
    const result = unlockPdf(bytes('dicht'), controller.signal);
    const w = await worker();
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(w.terminated).toBe(true);
  });

  it('is er al gestopt, dan start er geen worker', async () => {
    await expect(unlockPdf(bytes('dicht'), AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(FakeWorker.all).toHaveLength(0);
  });
});

describe('readSources met beveiligde bestanden', () => {
  const files = new Map([
    [1, new File(['gewoon'], 'a.pdf')],
    [2, new File(['dicht'], 'b.pdf')],
  ]);
  const pages = [...initialPages(2, 1, 0), ...initialPages(2, 2, 2)];

  it('haalt alleen van de goedgekeurde bestanden de beveiliging, één keer per bestand', async () => {
    const result = readSources(files, pages, { unlock: new Set([2]) });
    const w = await worker();
    expect(w.got).toEqual(bytes('dicht'));
    w.onmessage!({ data: bytes('open') });
    expect(await result).toEqual(
      new Map([
        [1, bytes('gewoon')],
        [2, bytes('open')],
      ]),
    );
    expect(FakeWorker.all).toHaveLength(1);
  });

  it('zonder toestemming blijft het bestand zoals het is', async () => {
    expect((await readSources(files, pages)).get(2)).toEqual(bytes('dicht'));
    expect(FakeWorker.all).toHaveLength(0);
  });

  it('mislukt het, dan de eigen melding', async () => {
    const result = readSources(files, pages, { unlock: new Set([2]) });
    (await worker()).onmessage!({ data: null });
    await expect(result).rejects.toMatchObject({ code: 'unlock' });
  });

  it('een bestand dat niet te lezen is, houdt zijn eigen melding', async () => {
    const { file } = flakyFile('weg.pdf', Infinity);
    await expect(
      readSources(new Map([[1, file]]), initialPages(1, 1), { unlock: new Set([1]) }),
    ).rejects.toMatchObject({ code: 'unreadable' });
    expect(FakeWorker.all).toHaveLength(0);
  });

  it('Stoppen telt als gestopt, niet als mislukt, en het volgende bestand begint niet meer', async () => {
    const controller = new AbortController();
    const result = readSources(files, [...initialPages(1, 2, 0), ...initialPages(1, 1, 1)], {
      unlock: new Set([1, 2]),
      signal: controller.signal,
    });
    await worker();
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeWorker.all).toHaveLength(1);
  });
});
