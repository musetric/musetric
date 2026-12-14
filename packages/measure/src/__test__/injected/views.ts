import { type Engine } from '@musetric/engine';
import { type GesturePlace, type GestureSpan } from '../gestureRun.js';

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

const findLoopEnd = () =>
  assertFound(
    findGrips()
      .filter((grip) => grip.style.transform.startsWith('translateX'))
      .map(toBox)
      .toSorted((left, right) => left.left - right.left)
      .at(-1),
    "loop's end",
  );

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

const toSpan = (words: ShownWord[], sampleRate: number): GestureSpan => ({
  fromFrame: Math.round(words[0].start * sampleRate),
  toFrame: Math.round(words[words.length - 1].end * sampleRate),
});

export type FoundPlace = { box: Box; words?: GestureSpan };

const findWord = (engine: Engine, outside: boolean): FoundPlace => {
  const { sampleRate } = engine.opened;
  const { range } = engine.store.get();
  const apart = otherWordSeconds * sampleRate;
  const word = assertFound(
    readWords().findLast(
      (shown) =>
        !outside ||
        (range !== undefined &&
          (shown.start * sampleRate > range.toFrame + apart ||
            shown.end * sampleRate < range.fromFrame - apart)),
    ),
    outside ? 'word outside the loop' : 'word of the lyrics',
  );
  return { box: word.box, words: toSpan([word], sampleRate) };
};

const findWordsOfLine = (engine: Engine): FoundPlace => {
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
    box: {
      left,
      top,
      width: last.left + last.width / 2 - left,
      height: last.top + last.height / 2 - top,
    },
    words: toSpan(line, engine.opened.sampleRate),
  };
};

const findLineOverPicture = () => {
  const picture = findSpectrogram();
  const line = assertFound(findLine(), 'cursor line over the spectrogram');
  return { ...picture, left: line.left + line.width / 2 };
};

const places: Record<GesturePlace, (engine: Engine) => FoundPlace> = {
  picture: () => ({ box: findSpectrogram() }),
  line: () => ({ box: findLineOverPicture() }),
  control: () => ({ box: findControl() }),
  bar: () => ({ box: findProgressBar() }),
  tracks: () => ({ box: toBox(assertFound(findTracks(), 'tracks')) }),
  word: (engine) => findWord(engine, false),
  wordOutsideLoop: (engine) => findWord(engine, true),
  wordsOfLine: findWordsOfLine,
  loopEnd: () => {
    const end = findLoopEnd();
    const picture = findSpectrogram();
    return { box: { ...picture, left: end.left + end.width / 2 } };
  },
};

export const findPlace = (engine: Engine, place: GesturePlace): FoundPlace =>
  places[place](engine);
