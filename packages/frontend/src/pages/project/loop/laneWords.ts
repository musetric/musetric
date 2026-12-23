import { type api } from '@musetric/api';
import { type PieceSpan } from '../piece/pieceModel.js';

const wordGap = 4;
const mostSlide = 26;
const nameInset = 9;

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

export const placeLaneWords = (place: LaneWordsPlace): LaneText[] => {
  const { subtitle, piece, width, getX, measure } = place;
  let free = -Infinity;
  let slide = 0;
  const words = subtitle
    .flatMap((segment) => segment.words)
    .map((word): LaneText => {
      const text = word.text.trim();
      const middle = (word.start + word.end) / 2;
      const inside = middle >= piece.from && middle <= piece.to;
      const own = getX(word.start);
      const x = Math.max(own, free);
      free = x + measure(text) + wordGap;
      slide = inside ? Math.max(slide, x - own) : slide;
      return { text, x, inside };
    });
  if (slide <= mostSlide) {
    return words;
  }
  const from = Math.max(0, getX(piece.from)) + nameInset;
  const to = Math.min(width, getX(piece.to)) - nameInset;
  const name = words
    .filter((word) => word.inside)
    .map((word) => word.text)
    .join(' ');
  return [
    { text: cutToWidth(name, to - from, measure), x: from, inside: true },
  ];
};
