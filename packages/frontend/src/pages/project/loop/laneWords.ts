import { type api } from '@musetric/api';
import { type PieceSpan } from '../piece/pieceModel.js';
import { isSubtitleWordInSpan } from '../subtitle/subtitleTiming.js';

const wordGap = 4;
const mostSlide = 26;
const edgeInset = 15;

const cutToWidth = (
  text: string,
  width: number,
  measure: (text: string) => number,
): string => {
  if (measure(text) <= width) {
    return text;
  }
  let length = text.length - 1;
  while (length > 0 && measure(`${text.slice(0, length)}…`) > width) {
    length -= 1;
  }
  return length > 0 ? `${text.slice(0, length).trimEnd()}…` : '';
};

export type LaneText = {
  text: string;
  x: number;
  inside: boolean;
};

export type LaneWordsPlace = {
  subtitle: readonly api.subtitle.Segment[];
  piece: PieceSpan;
  width: number;
  getX: (seconds: number) => number;
  measure: (text: string) => number;
};

export const placeLaneWords = (place: LaneWordsPlace): LaneText[] => {
  const { subtitle, piece, width, getX, measure } = place;
  const from = Math.max(0, getX(piece.from)) + edgeInset;
  const to = Math.min(width, getX(piece.to)) - edgeInset;
  const names: string[] = [];
  let free = -Infinity;
  let slide = 0;
  const words = subtitle
    .flatMap((segment) => segment.words)
    .map((word): LaneText => {
      const name = word.text.trim();
      const inside = isSubtitleWordInSpan(word, piece.from, piece.to);
      const start = getX(word.start);
      const own = inside ? Math.max(start, from) : start;
      const x = Math.max(own, free);
      const text = inside ? cutToWidth(name, to - x, measure) : name;
      if (inside) {
        names.push(name);
        slide = text === '' ? Infinity : Math.max(slide, x - own);
      }
      free = x + measure(text) + wordGap;
      return { text, x, inside };
    });
  if (slide <= mostSlide) {
    return words;
  }
  const name = cutToWidth(names.join(' '), to - from, measure);
  return [{ text: name, x: from, inside: true }];
};
