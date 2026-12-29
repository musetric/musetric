import { type NoteArrow } from './arrows.cross.js';
import { type SongSpan } from './coverage.es.js';

const apartSeconds = 0.25;

export const listArrowsWithin = (
  arrows: readonly NoteArrow[],
  span: SongSpan,
): NoteArrow[] => {
  const shown: NoteArrow[] = [];
  const inside = arrows
    .filter(
      (arrow) =>
        arrow.tail.seconds >= span.start && arrow.tail.seconds <= span.end,
    )
    .toSorted((left, right) => right.weight - left.weight);
  for (const arrow of inside) {
    const isTold = shown.some(
      (other) =>
        other.missIndex === arrow.missIndex ||
        Math.abs(other.tail.seconds - arrow.tail.seconds) < apartSeconds,
    );
    if (!isTold) {
      shown.push(arrow);
    }
  }
  return shown.toSorted(
    (left, right) => left.tail.seconds - right.tail.seconds,
  );
};
