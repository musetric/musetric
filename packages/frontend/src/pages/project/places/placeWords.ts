import { type api } from '@musetric/api';
import { type Place } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { formatDuration } from '../../../common/formatDuration.js';
import { type PlacesChange } from './comparePlaces.js';

const littleSeconds = 0.25;
const littleCents = 80;
const otherNoteCents = 200;
const leastNamedCents = 35;
const leastNamedSeconds = 0.1;
const leastWordSeconds = 0.12;
const longestQuote = 30;

export const getPlaceTitle = (t: TFunction, place: Place): string => {
  const { kind, cents, lateSeconds } = place;
  if (kind === 'time') {
    const little = Math.abs(lateSeconds) < littleSeconds;
    if (lateSeconds > 0) {
      return little
        ? t('pages.project.places.sing.littleEarlier')
        : t('pages.project.places.sing.earlier');
    }
    return little
      ? t('pages.project.places.sing.littleLater')
      : t('pages.project.places.sing.later');
  }
  if (Math.abs(cents) >= otherNoteCents) {
    return cents > 0
      ? t('pages.project.places.note.lower')
      : t('pages.project.places.note.higher');
  }
  const little = Math.abs(cents) < littleCents;
  if (cents > 0) {
    return little
      ? t('pages.project.places.sing.littleLower')
      : t('pages.project.places.sing.lower');
  }
  return little
    ? t('pages.project.places.sing.littleHigher')
    : t('pages.project.places.sing.higher');
};

const getSeenFirst = (t: TFunction, place: Place): string => {
  if (place.kind === 'time') {
    return place.lateSeconds > 0
      ? t('pages.project.places.seen.after')
      : t('pages.project.places.seen.before');
  }
  return place.cents > 0
    ? t('pages.project.places.seen.above')
    : t('pages.project.places.seen.below');
};

export const getPlaceSeen = (t: TFunction, place: Place): string => {
  const { kind, cents, lateSeconds } = place;
  const seen = getSeenFirst(t, place);
  if (kind === 'time') {
    if (Math.abs(cents) < leastNamedCents) {
      return seen;
    }
    return cents > 0
      ? t('pages.project.places.seen.alsoHigh', { seen })
      : t('pages.project.places.seen.alsoLow', { seen });
  }
  if (Math.abs(lateSeconds) < leastNamedSeconds) {
    return seen;
  }
  return lateSeconds > 0
    ? t('pages.project.places.seen.alsoLate', { seen })
    : t('pages.project.places.seen.alsoEarly', { seen });
};

const trimEnd = (text: string) => text.replace(/[,.]$/, '');

export const quotePlace = (
  place: Place,
  line: api.subtitle.Segment | undefined,
): string => {
  const words = (line?.words ?? [])
    .filter((word) => {
      const heard =
        Math.min(word.end, place.end) - Math.max(word.start, place.start);
      return heard > Math.min(leastWordSeconds, (word.end - word.start) / 2);
    })
    .map((word) => word.text.trim());
  const [first] = words;
  const last = words.at(-1);
  if (last === undefined) {
    return formatDuration(place.start);
  }
  const whole = trimEnd(words.join(' '));
  const short = `${first} … ${trimEnd(last)}`;
  return `“${whole.length <= longestQuote ? whole : short}”`;
};

export const getPlaceWords = (
  t: TFunction,
  place: Place,
  line: api.subtitle.Segment | undefined,
): string =>
  `${getPlaceTitle(t, place)}. ${quotePlace(place, line)}: ${getPlaceSeen(t, place)}`;

export const getChangeWords = (
  t: TFunction,
  change: PlacesChange,
  count: number,
): string =>
  [
    change.gone > 0 &&
      t('pages.project.places.change.gone', { count: change.gone }),
    change.gone > 0 &&
      change.come > 0 &&
      t('pages.project.places.change.come', { count: change.come }),
    count > 0 && t('pages.project.places.toSing', { count }),
    count === 0 &&
      (change.before > 0
        ? t('pages.project.places.change.noneLeft')
        : t('pages.project.places.change.none')),
  ]
    .filter((words) => words !== false)
    .join('. ');

export type ButtonWords = {
  name: string;
  words: string;
};

export const getButtonWords = (
  t: TFunction,
  count: number,
  sought: boolean,
): ButtonWords => {
  const known = count > 0;
  const words = known
    ? t('pages.project.places.count', { count })
    : t('pages.project.places.none');
  if (sought) {
    return {
      name: t('pages.project.places.sought'),
      words: known ? words : t('pages.project.places.name'),
    };
  }
  return {
    name: known
      ? t('pages.project.places.toSing', { count })
      : t('pages.project.places.change.none'),
    words,
  };
};
