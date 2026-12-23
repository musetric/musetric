import { type Engine } from '@musetric/engine';
import { type GesturePlace, type GestureSpan } from '../gestureRun.js';
import { type InputPoint } from '../measureInput.js';

export type Box = { left: number; top: number; width: number; height: number };

export const toBox = (element: Element): Box => {
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
};

const progressMax = 1000;
const lineMostWidth = 1.5;
const controlMargin = 4;
const otherWordSeconds = 1;

const assertFound = <Value>(value: Value | undefined, what: string): Value => {
  if (value === undefined) {
    throw new Error(`The page shows no ${what}`);
  }
  return value;
};

const area = (box: Box) => box.width * box.height;

export const findSpectrogram = (): Box =>
  assertFound(
    [...document.querySelectorAll('canvas')]
      .map(toBox)
      .toSorted((left, right) => area(right) - area(left))
      .at(0),
    'spectrogram',
  );

export const findProgressInput = (): HTMLInputElement =>
  assertFound(
    document.querySelector<HTMLInputElement>(
      `input[type="range"][max="${progressMax}"]`,
    ) ?? undefined,
    'progress bar',
  );

export const readProgressRatio = (input: HTMLInputElement) =>
  Number(input.value) / progressMax;

const findProgressBar = () =>
  toBox(
    assertFound(
      findProgressInput().closest('.MuiSlider-root')?.parentElement ??
        undefined,
      'progress bar',
    ),
  );

const tracksPlayed = '--tracks-played-width';

export const findTracks = (): HTMLElement | undefined =>
  document.querySelector<HTMLElement>(`[style*="${tracksPlayed}"]`) ??
  undefined;

export const readTracksRatio = (tracks: HTMLElement, width: number) =>
  Number.parseFloat(tracks.style.getPropertyValue(tracksPlayed)) / width;

const findGrips = () =>
  [...document.querySelectorAll('div')].filter(
    (element) => getComputedStyle(element).cursor === 'ew-resize',
  );

export const findLine = (): Box | undefined => {
  const picture = findSpectrogram();
  return findGrips()
    .flatMap((grip) => (grip.parentElement ? [toBox(grip.parentElement)] : []))
    .find(
      (box) =>
        box.width > 0 &&
        box.width <= lineMostWidth &&
        box.top < picture.top + picture.height &&
        box.top + box.height > picture.top,
    );
};

const isOver = (box: Box, outer: Box) =>
  box.top < outer.top + outer.height &&
  box.top + box.height > outer.top &&
  box.left < outer.left + outer.width &&
  box.left + box.width > outer.left;

const findLoopEdge = (edge: 'from' | 'to', name: string): Box => {
  const picture = findSpectrogram();
  const zone = assertFound(
    [...document.querySelectorAll(`[data-piece-edge="${edge}"]`)]
      .map(toBox)
      .find((box) => isOver(box, picture)),
    name,
  );
  return { ...zone, left: zone.left + zone.width / 2, width: picture.width };
};

const isInside = (box: Box, outer: Box) =>
  box.left >= outer.left + controlMargin &&
  box.top >= outer.top + controlMargin &&
  box.left + box.width <= outer.left + outer.width - controlMargin &&
  box.top + box.height <= outer.top + outer.height - controlMargin;

const findControl = () => {
  const picture = findSpectrogram();
  const controls = [...document.querySelectorAll('button')]
    .filter((button) => !button.disabled)
    .map(toBox)
    .filter((box) => box.width > 0 && isInside(box, picture));
  return assertFound(controls.at(0), 'control over the spectrogram');
};

type ShownWord = {
  box: Box;
  line: string;
  start: number;
  end: number;
};

export const readWords = (): ShownWord[] =>
  [
    ...document.querySelectorAll<HTMLElement>('[data-subtitle-word-start]'),
  ].flatMap((word) => {
    const box = toBox(word);
    const top = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    const segment = word.closest<HTMLElement>('[data-subtitle-segment-index]');
    if (!segment || !top || !(word === top || word.contains(top))) {
      return [];
    }
    return [
      {
        box,
        line: segment.dataset.subtitleSegmentIndex ?? '',
        start: Number(word.dataset.subtitleWordStart),
        end: Number(word.dataset.subtitleWordEnd),
      },
    ];
  });

const isBelowMiddle = (line: Element, list: Element) => {
  const { top, height } = toBox(list);
  return toBox(line).top > top + height / 2;
};

export const readNextScroll = (): number | undefined => {
  const next = document.querySelector(
    '[data-subtitle-segment-status="active"] + [data-subtitle-segment-index]',
  );
  const list = next?.parentElement;
  if (!next || !list || !isBelowMiddle(next, list)) {
    return undefined;
  }
  const words = next.previousElementSibling?.querySelectorAll<HTMLElement>(
    '[data-subtitle-word-end]',
  );
  return Number([...(words ?? [])].at(-1)?.dataset.subtitleWordEnd);
};

const toSpan = (words: ShownWord[], sampleRate: number): GestureSpan => ({
  fromFrame: Math.round(words[0].start * sampleRate),
  toFrame: Math.round(words[words.length - 1].end * sampleRate),
});

export const readTouchedWords = (
  engine: Engine,
  place: GesturePlace,
  point: InputPoint,
): GestureSpan | undefined => {
  const words = readWords();
  const touched = words.find(
    (word) =>
      point.x >= word.box.left &&
      point.x < word.box.left + word.box.width &&
      point.y >= word.box.top &&
      point.y < word.box.top + word.box.height,
  );
  if (!touched) {
    return undefined;
  }
  return toSpan(
    place === 'wordsOfLine'
      ? words.filter((word) => word.line === touched.line)
      : [touched],
    engine.opened.sampleRate,
  );
};

const findWord = (engine: Engine, outside: boolean): Box => {
  const { sampleRate } = engine.opened;
  const { range } = engine.store.get();
  const apart = otherWordSeconds * sampleRate;
  const words = readWords().filter(
    (shown) =>
      !outside ||
      (range !== undefined &&
        (shown.start * sampleRate > range.toFrame + apart ||
          shown.end * sampleRate < range.fromFrame - apart)),
  );
  const withoutLength = outside
    ? words.findLast((shown) => shown.start === shown.end)
    : undefined;
  return assertFound(
    withoutLength ?? words.at(-1),
    outside ? 'word outside the loop' : 'word of the lyrics',
  ).box;
};

const findWordsOfLine = (): Box => {
  const words = readWords();
  const middle = words.at(Math.floor(words.length / 2));
  const line = words.filter((word) => word.line === middle?.line);
  if (line.length < 2) {
    throw new Error('The page shows no line of two words or more');
  }
  const [first, last] = [line[0].box, line[line.length - 1].box];
  const left = first.left + first.width / 2;
  const top = first.top + first.height / 2;
  return {
    left,
    top,
    width: last.left + last.width / 2 - left,
    height: last.top + last.height / 2 - top,
  };
};

const findLineOverPicture = () => {
  const picture = findSpectrogram();
  const line = assertFound(findLine(), 'cursor line over the spectrogram');
  return { ...picture, left: line.left + line.width / 2 };
};

const places: Record<GesturePlace, (engine: Engine) => Box> = {
  picture: findSpectrogram,
  line: findLineOverPicture,
  control: findControl,
  bar: findProgressBar,
  tracks: () => toBox(assertFound(findTracks(), 'tracks')),
  word: (engine) => findWord(engine, false),
  wordOutsideLoop: (engine) => findWord(engine, true),
  wordAtLineEnd: (engine) => findWord(engine, false),
  wordsOfLine: findWordsOfLine,
  loopStart: () => findLoopEdge('from', "loop's start"),
  loopEnd: () => findLoopEdge('to', "loop's end"),
};

export const findPlace = (engine: Engine, place: GesturePlace): Box =>
  places[place](engine);
