import { isSamePlace, type Place } from '@musetric/engine';

const hasOthers = (places: readonly Place[], from: readonly Place[]) =>
  places.some((place) => !from.some((other) => isSamePlace(place, other)));

export type PlacesChange = 'first' | 'changed' | 'none';

export const comparePlaces = (
  before: readonly Place[],
  now: readonly Place[],
): PlacesChange | undefined => {
  if (now.length === 0) {
    return before.length > 0 ? 'none' : undefined;
  }
  if (before.length === 0) {
    return 'first';
  }
  return hasOthers(before, now) || hasOthers(now, before)
    ? 'changed'
    : undefined;
};
