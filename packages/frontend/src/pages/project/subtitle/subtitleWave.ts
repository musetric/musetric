import { joinLetters, splitLetters } from './subtitleLetters.js';
import {
  findSubtitleWordElement,
  type SubtitleTap,
} from './subtitleWordHit.js';

const hopMs = 380;
const flashMs = 520;
const letterDelayMs = 34;
const wordDelayMs = 38;
const longestLineDelayMs = 420;
const highestLetter = 0.62;
const lowestLetter = 0.16;
const letterFade = 0.12;
const wordHeight = 0.34;

const textSelector = '[data-subtitle-word-text]';

const isStill = (): boolean =>
  matchMedia('(prefers-reduced-motion: reduce)').matches;

const flash = (word: HTMLElement, color: string, delay: number) => {
  word.animate([{ color }, { color, offset: 0.35 }, {}], {
    duration: flashMs,
    delay,
  });
};

const hop = async (
  element: HTMLElement,
  height: number,
  delay: number,
): Promise<void> => {
  const { finished } = element.animate(
    [
      { transform: 'none', easing: 'cubic-bezier(0.2, 0.8, 0.4, 1)' },
      {
        transform: `translateY(${-height}em)`,
        offset: 0.38,
        easing: 'cubic-bezier(0.5, 0, 0.7, 0.5)',
      },
      { transform: 'none', offset: 0.8 },
      { transform: `translateY(${-height * 0.12}em)`, offset: 0.9 },
      { transform: 'none' },
    ],
    { duration: hopMs, delay },
  );
  await finished;
};

const findNearestLetter = (letters: HTMLElement[], clientX: number): number => {
  const distances = letters.map((letter) => {
    const { left, width } = letter.getBoundingClientRect();
    return Math.abs(left + width / 2 - clientX);
  });
  return distances.indexOf(Math.min(...distances));
};

const waveWord = async (word: HTMLElement, clientX: number) => {
  const letters = splitLetters(word);
  const touched = findNearestLetter(letters, clientX);
  await Promise.allSettled(
    letters.map(async (letter, index) => {
      const distance = Math.abs(index - touched);
      await hop(
        letter,
        Math.max(lowestLetter, highestLetter - distance * letterFade),
        distance * letterDelayMs,
      );
    }),
  );
  if (letters[0].parentElement === word) {
    joinLetters(word);
  }
};

const waveLine = (words: HTMLElement[], color: string) => {
  const delay = Math.min(wordDelayMs, longestLineDelayMs / words.length);
  words.forEach((word, index) => {
    flash(word, color, index * delay);
    if (!isStill()) {
      void hop(word, wordHeight, index * delay);
    }
  });
};

export const playSubtitleWave = (
  content: HTMLElement,
  tap: SubtitleTap,
  color: string,
): void => {
  const element = findSubtitleWordElement(content, tap.word);
  const word = element?.querySelector<HTMLElement>(textSelector);
  const line = element?.parentElement;
  if (!word || !line) {
    return;
  }
  line.animate([{ opacity: 1 }, { opacity: 1, offset: 0.7 }, {}], {
    duration: flashMs,
  });
  if (tap.beside) {
    waveLine([...line.querySelectorAll<HTMLElement>(textSelector)], color);
    return;
  }
  flash(word, color, 0);
  if (!isStill()) {
    void waveWord(word, tap.clientX);
  }
};
