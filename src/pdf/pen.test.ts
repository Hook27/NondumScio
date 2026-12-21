import { PDFDocument, degrees } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { Point } from '../annotations/geometry';
import type { Annotation } from '../annotations/model';
import { initialPages, rotatePages } from '../pages/plan';
import { buildPdf } from './save';

/** Pagina's van 600 × 800, sommige in het bestand zelf gedraaid (/Rotate). */
async function makeSource(rotations: number[]) {
  const doc = await PDFDocument.create();
  for (const rotation of rotations) {
    const page = doc.addPage([600, 800]);
    if (rotation) page.setRotation(degrees(rotation));
  }
  return new Uint8Array(await doc.save());
}

const stroke = (page: number, points: Point[], extra: Partial<Annotation> = {}) =>
  ({ id: 1, page, kind: 'pen', points, color: '#2c56c9', strokeWidth: 5, ...extra }) as Annotation;

/** Een V: het laagste punt van de vloeiende lijn ligt op 2/3 van de eerste bocht, niet bij (150, 200). */
const V = [
  { x: 100, y: 100 },
  { x: 150, y: 200 },
  { x: 200, y: 100 },
];

type Matrix = [number, number, number, number, number, number];
const multiply = ([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix => [
  a * g + b * i,
  a * h + b * j,
  c * g + d * i,
  c * h + d * j,
  e * g + f * i + k,
  e * h + f * j + l,
];

/**
 * Elke lijn die op een pagina getrokken wordt, zoals de echte pdf.js (de uitvoering voor Node) hem
 * leest: kleur, dikte, uiteinden, hoeken, de soorten stukken (rechte lijn of bocht) en de omvang
 * op de pagina zoals je hem ziet (met /Rotate en de extra draaiing).
 */
async function strokesOf(bytes: Uint8Array, pageNumber = 1, how: 'stroke' | 'fill' = 'stroke') {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    '../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    import.meta.url,
  ).href;
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  const { OPS } = pdfjs;
  const found = [];
  let state = {
    matrix: [1, 0, 0, 1, 0, 0] as Matrix,
    color: '',
    width: 1,
    cap: 0,
    join: 0,
    opacity: 1,
  };
  const stack: (typeof state)[] = [];
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] as unknown[];
    if (fn === OPS.save) stack.push({ ...state });
    else if (fn === OPS.restore) state = stack.pop() ?? state;
    else if (fn === OPS.transform) state.matrix = multiply(args as Matrix, state.matrix);
    else if (fn === (how === 'fill' ? OPS.setFillRGBColor : OPS.setStrokeRGBColor)) {
      state.color = args[0] as string;
    } else if (fn === OPS.setLineWidth) state.width = args[0] as number;
    else if (fn === OPS.setGState) {
      for (const [key, value] of args[0] as [string, number][]) {
        if (key === 'CA') state.opacity = value;
      }
    } else if (fn === OPS.setLineCap) state.cap = args[0] as number;
    else if (fn === OPS.setLineJoin) state.join = args[0] as number;
    else if (fn === OPS.constructPath && args[0] === OPS[how]) {
      const [data] = args[1] as [ArrayLike<number>];
      const kinds = [];
      for (let k = 0; k < data.length;) {
        const kind = data[k]!;
        kinds.push(kind === 0 ? 'move' : kind === 1 ? 'line' : 'curve');
        k += kind === 2 ? 7 : kind === 4 ? 1 : 3;
      }
      // De omvang die pdf.js zelf uitrekent (met de echte uitersten van de bochten), naar het scherm.
      const [x0, y0, x1, y1] = Array.from(args[2] as ArrayLike<number>);
      const [a, b, c, d, e, f] = state.matrix;
      const corners = [
        [x0!, y0!],
        [x1!, y1!],
      ].map(([x, y]) => viewport.convertToViewportPoint(a * x! + c * y! + e, b * x! + d * y! + f));
      const xs = corners.map(([x]) => x!);
      const ys = corners.map(([, y]) => y!);
      found.push({
        color: state.color,
        width: state.width,
        opacity: state.opacity,
        cap: state.cap,
        join: state.join,
        kinds,
        box: {
          x: Math.min(...xs),
          y: Math.min(...ys),
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        },
      });
    }
  }
  page.cleanup();
  await pdf.loadingTask.destroy();
  return found;
}

function expectBox(
  box: { x: number; y: number; width: number; height: number },
  expected: typeof box,
) {
  expect(box.x).toBeCloseTo(expected.x, 2);
  expect(box.y).toBeCloseTo(expected.y, 2);
  expect(box.width).toBeCloseTo(expected.width, 2);
  expect(box.height).toBeCloseTo(expected.height, 2);
}

describe('een streep van de pen in de PDF', () => {
  it('is een vloeiende lijn in de gekozen kleur en dikte, met ronde uiteinden en hoeken', async () => {
    const pages = initialPages(1);
    const bytes = await buildPdf(new Map([[0, await makeSource([0])]]), pages, {
      annotations: [stroke(pages[0]!.key, V)],
    });
    const [line, ...rest] = await strokesOf(bytes);
    expect(rest).toEqual([]);
    expect(line).toMatchObject({ color: '#2c56c9', width: 5, cap: 1, join: 1 });
    // Eerst de bocht naar het midden van het tweede lijnstuk, dan het laatste stuk.
    expect(line!.kinds).toEqual(['move', 'curve', 'curve']);
    // Van x 100 tot 200; het laagste punt is dat van de kwadratische bocht met (150, 200) als
    // stuurpunt naar (175, 150): op t = 2/3, y = 166,67. Bij een gewone hoek zou het 200 zijn.
    expectBox(line!.box, { x: 100, y: 100, width: 100, height: 200 / 3 });
  });

  it('staat op een gedraaide pagina op dezelfde plek als op het scherm', async () => {
    // Pagina in het bestand rechtsom gedraaid (/Rotate 90): basisstand 800 × 600. Daarna bij
    // Pagina's nog een kwartslag rechtsom: je ziet 600 × 800, en een punt (x, y) van de basisstand
    // staat op het scherm op (600 − y, x).
    const start = initialPages(1);
    const pages = rotatePages(start, new Set([start[0]!.key]), 90);
    const bytes = await buildPdf(new Map([[0, await makeSource([90])]]), pages, {
      annotations: [stroke(pages[0]!.key, V)],
    });
    const [line] = await strokesOf(bytes);
    expectBox(line!.box, { x: 600 - 100 - 200 / 3, y: 100, width: 200 / 3, height: 100 });
  });

  it('is bij twee punten één recht stuk', async () => {
    const pages = initialPages(1);
    const bytes = await buildPdf(new Map([[0, await makeSource([0])]]), pages, {
      annotations: [
        stroke(pages[0]!.key, [
          { x: 10, y: 20 },
          { x: 70, y: 60 },
        ]),
      ],
    });
    const [line] = await strokesOf(bytes);
    expect(line!.kinds).toEqual(['move', 'curve']);
    expectBox(line!.box, { x: 10, y: 20, width: 60, height: 40 });
  });

  it('van de markeerstift is hij breed en doorzichtig; de pen erna is weer dekkend', async () => {
    const pages = initialPages(1);
    const key = pages[0]!.key;
    const bytes = await buildPdf(new Map([[0, await makeSource([0])]]), pages, {
      annotations: [
        stroke(key, V, {
          kind: 'marker',
          color: '#ffd60a',
          strokeWidth: 12,
        } as Partial<Annotation>),
        stroke(key, V, { id: 2 }),
        stroke(key, V, { id: 3, kind: 'marker', strokeWidth: 24 } as Partial<Annotation>),
      ],
    });
    const lines = await strokesOf(bytes);
    // Elke streep is één lijn: zo wordt hij in één keer gekleurd, ook waar hij zichzelf kruist.
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ color: '#ffd60a', width: 12, cap: 1, join: 1 });
    expect(lines[0]!.opacity).toBeCloseTo(0.4, 5);
    expect(lines[1]).toMatchObject({ color: '#2c56c9', width: 5, opacity: 1 });
    expect(lines[2]!.width).toBe(24);
    expect(lines[2]!.opacity).toBeCloseTo(0.4, 5);
    expectBox(lines[0]!.box, { x: 100, y: 100, width: 100, height: 200 / 3 });
  });

  it('met een stylus getekend is hij een gevulde vorm, dun waar je licht drukte en dik waar hard', async () => {
    const start = initialPages(2);
    const pages = rotatePages(start, new Set([start[1]!.key]), 90);
    // Van heel licht (30 % van 10 punten) naar zo hard mogelijk (170 %).
    const line = [
      { x: 100, y: 300, pressure: 0 },
      { x: 300, y: 300, pressure: 1 },
    ];
    const bytes = await buildPdf(new Map([[0, await makeSource([0, 0])]]), pages, {
      annotations: [
        stroke(pages[0]!.key, line, { strokeWidth: 10 }),
        stroke(pages[1]!.key, line, { id: 2, strokeWidth: 10 }),
      ],
    });
    expect(await strokesOf(bytes, 1)).toEqual([]);
    const filled = await strokesOf(bytes, 1, 'fill');
    expect(filled).toHaveLength(1);
    expect(filled[0]!.color).toBe('#2c56c9');
    // Links 1,5 voorbij het begin, rechts 8,5 voorbij het eind; boven en onder 8,5.
    expectBox(filled[0]!.box, { x: 98.5, y: 291.5, width: 210, height: 17 });
    // Een kwartslag gedraaid bij Pagina's: (x, y) staat op (800 − y, x).
    const [turned] = await strokesOf(bytes, 2, 'fill');
    expectBox(turned!.box, { x: 491.5, y: 98.5, width: 17, height: 210 });
  });
});
