import { type api } from '@musetric/api';
import { goalOverSingerDb } from '../voiceLevel/level.js';
import { mean } from './levels.es.js';
import { heardBlockSeconds, type HeardRun } from './protocol.cross.js';
import {
  findSungTogether,
  type HeardBlocks,
  leastHeldSeconds,
  quantile,
  type TakeSeconds,
} from './sungTogether.js';

const silentDb = -120;
const leastLeadSeconds = 10;
const windowBlocks = 30;
const stretchBlocks = 100;
const leastSeconds = 10;
export const leastFarSeconds = 4;
const audibleDb = 1.5;
const farDb = 8;
const unevenDb = 4;
const doubt = 2;
const sameSide = 0.75;
const fullScaleDb = -0.1;
const leastBrokenBlocks = 3;
const brokenWithinBlocks = 100;

const split = (
  blocks: readonly number[],
  size: number,
  fewest: number,
): number[][] => {
  const count = Math.max(fewest, Math.round(blocks.length / size));
  const edge = (index: number) => Math.round((index * blocks.length) / count);
  return Array.from({ length: count }, (_, index) =>
    blocks.slice(edge(index), edge(index + 1)),
  );
};

const isSteady = (offsetDb: number, windows: readonly number[]): boolean => {
  const pastSide = (valueDb: number) =>
    offsetDb < 0 ? -goalOverSingerDb - valueDb : valueDb;
  const pastDb = pastSide(offsetDb);
  const past = windows.map(pastSide);
  const middle = mean(past);
  const spread = Math.sqrt(
    past.reduce((sum, value) => sum + (value - middle) ** 2, 0) /
      Math.max(1, past.length - 1),
  );
  const onItsSide = past.filter((value) => value >= audibleDb / 2);
  return (
    pastDb >= audibleDb &&
    pastDb >= (doubt * spread) / Math.sqrt(past.length) &&
    onItsSide.length / past.length >= sameSide
  );
};

export type TakeLoudnessKind =
  'none' | 'short' | 'fine' | 'steady' | 'uneven' | 'far';

export type TakeLoudnessOffset = {
  offsetDb: number;
  leastDb: number;
  mostDb: number;
};

export type TakeLoudness = TakeSeconds & {
  kind: TakeLoudnessKind;
  offset?: TakeLoudnessOffset;
};

export const judgeTakeLoudness = (heard: HeardBlocks): TakeLoudness => {
  const { seconds, together, measure } = findSungTogether(heard);
  const { leadSeconds, sungSeconds, heldSeconds } = seconds;
  const isEmpty =
    leadSeconds >= leastLeadSeconds && heldSeconds < leastHeldSeconds;
  if (sungSeconds < leastFarSeconds) {
    return { kind: isEmpty ? 'none' : 'short', ...seconds };
  }

  const offsetDb = measure(together);
  if (isEmpty && offsetDb + goalOverSingerDb <= -farDb) {
    return { kind: 'none', ...seconds };
  }
  const stretches = split(together, stretchBlocks, 2).map(measure);
  const offset = {
    offsetDb,
    leastDb: Math.min(...stretches),
    mostDb: Math.max(...stretches),
  };
  const kindOf = (): TakeLoudnessKind => {
    if (Math.abs(offsetDb) >= farDb) {
      return 'far';
    }
    if (sungSeconds < leastSeconds) {
      return 'short';
    }
    if (quantile(stretches, 0.9) - quantile(stretches, 0.1) > unevenDb) {
      return 'uneven';
    }
    return isSteady(offsetDb, split(together, windowBlocks, 1).map(measure))
      ? 'steady'
      : 'fine';
  };
  return { kind: kindOf(), ...seconds, offset };
};

const breaksUp = (topDb: number, microphoneGainDb: number): boolean =>
  topDb - microphoneGainDb >= fullScaleDb;

export const isOverloaded = (
  runs: readonly HeardRun[],
  microphoneGainDb: number,
  leastBlocks = leastBrokenBlocks,
): boolean =>
  runs.some((run) => {
    const broken = run.topDb.flatMap((level, block) =>
      breaksUp(level, microphoneGainDb) ? [block] : [],
    );
    return broken.some(
      (block, index) =>
        index >= leastBlocks - 1 &&
        block - broken[index - leastBlocks + 1] < brokenWithinBlocks,
    );
  });

export const hearLeadUnder = (
  runs: readonly HeardRun[],
  lead: api.leadLoudness.get.Response,
  songGainDb: number,
): HeardBlocks => {
  const heard = runs.flatMap((run) =>
    run.lufs.map((level, block) => {
      const seconds =
        run.songSeconds + (block + 0.5) * heardBlockSeconds * run.tempo;
      const under =
        seconds < 0
          ? undefined
          : lead.lufs.at(Math.floor(seconds / lead.blockSeconds));
      return { voice: level, lead: (under ?? silentDb) + songGainDb };
    }),
  );
  return {
    lead: heard.map((block) => block.lead),
    voice: heard.map((block) => block.voice),
  };
};
