import { type api } from '@musetric/api';

const silentLufs = -70;
const gateDb = 10;
const pauseDb = 20;
const leastLeadSeconds = 3;
const windowBlocks = 4;

const meanDb = (levels: readonly number[]) =>
  10 *
  Math.log10(
    levels.reduce((sum, level) => sum + 10 ** (level / 10), 0) / levels.length,
  );

const readLoudness = (blocks: readonly number[]): number | undefined => {
  const heard = blocks
    .slice(windowBlocks - 1)
    .map((_, first) => meanDb(blocks.slice(first, first + windowBlocks)))
    .filter((level) => level > silentLufs);
  if (heard.length === 0) {
    return undefined;
  }
  const gate = meanDb(heard) - gateDb;
  return meanDb(heard.filter((level) => level > gate));
};

const isSung = (level: number, whole: number) => level > whole - pauseDb;

export const readSungBlocks = (
  lead: api.leadLoudness.get.Response,
): boolean[] | undefined => {
  const whole = readLoudness(lead.lufs);
  return whole === undefined
    ? undefined
    : lead.lufs.map((level) => isSung(level, whole));
};

export type SongPlace = {
  fromSeconds: number;
  seconds: number;
};

export const readLeadOffsetDb = (
  lead: api.leadLoudness.get.Response,
  place: SongPlace,
): number => {
  const { blockSeconds, lufs } = lead;
  const whole = readLoudness(lufs);
  if (whole === undefined) {
    return 0;
  }
  const from = Math.round(place.fromSeconds / blockSeconds);
  const count = Math.round(place.seconds / blockSeconds);
  const sung = lufs
    .slice(from, from + count)
    .filter((level) => isSung(level, whole));
  if (sung.length * blockSeconds < leastLeadSeconds) {
    return 0;
  }
  return (readLoudness(sung) ?? whole) - whole;
};
