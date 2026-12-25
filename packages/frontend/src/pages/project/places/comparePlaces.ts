import { type Place } from '@musetric/engine';

export const isSamePlace = (left: Place, right: Place): boolean =>
  left.phraseIndex === right.phraseIndex &&
  left.start < right.end &&
  right.start < left.end;

const countMissing = (places: readonly Place[], from: readonly Place[]) =>
  places.filter((place) => !from.some((other) => isSamePlace(place, other)))
    .length;

export type PlacesChange = {
  before: number;
  gone: number;
  come: number;
};

export const nothingFound: PlacesChange = { before: 0, gone: 0, come: 0 };

export const comparePlaces = (
  before: readonly Place[],
  now: readonly Place[],
): PlacesChange | undefined => {
  const gone = countMissing(before, now);
  const come = countMissing(now, before);
  return gone + come > 0 ? { before: before.length, gone, come } : undefined;
};
