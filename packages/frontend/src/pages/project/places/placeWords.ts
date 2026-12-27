import { type api } from '@musetric/api';
import { type Place } from '@musetric/engine';
import { formatDuration } from '@musetric/utils';
import { type TFunction } from 'i18next';

const littleSeconds = 0.25;
const littleCents = 80;
const otherNoteCents = 200;
const leastWordSeconds = 0.12;
const longestQuote = 30;

const getPlaceTitle = (t: TFunction, place: Place): string => {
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

const trimEnd = (text: string) => text.replace(/[,.]$/, '');

const quotePlace = (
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
): string => `${getPlaceTitle(t, place)}. ${quotePlace(place, line)}`;
