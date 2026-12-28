import { meanLevel } from './levels.es.js';
import {
  findSungTogether,
  type HeardBlocks,
  heldBlocks,
  leastPauseBlocks,
  quantile,
  type SungTogether,
  type TakeSeconds,
} from './sungTogether.js';
import { leastFarSeconds } from './verdict.js';

const quickBlocks = 3;
const quickDb = 5;
const overPausesDb = 3;
const leastTogether = 3;

const changesQuickly = (
  voice: readonly number[],
  blocks: readonly number[],
): boolean =>
  blocks.some((block) => {
    const from = Math.max(0, block - quickBlocks);
    const near = voice.slice(from, block + quickBlocks + 1);
    return Math.min(...near) <= voice[block] - quickDb;
  });

const standsOverPauses = (
  voice: readonly number[],
  found: SungTogether,
): boolean => {
  const { together, pauses } = found;
  if (pauses.length < leastPauseBlocks) {
    return false;
  }
  const loudest = quantile(pauses, 0.9) + overPausesDb;
  const over = together.filter((block) => voice[block] >= loudest);
  return over.length >= heldBlocks;
};

const isVoiceThere = (
  voice: readonly number[],
  found: SungTogether,
): boolean => {
  const { heldSeconds, sungSeconds } = found.seconds;
  return (
    heldSeconds > 0 ||
    sungSeconds >= leastFarSeconds ||
    standsOverPauses(voice, found)
  );
};

export type SungLoudness = TakeSeconds & {
  roomDb: number;
  offsetDb?: number;
  overRoomDb?: number;
  sure: boolean;
};

export const measureSinging = (heard: HeardBlocks): SungLoudness => {
  const found = findSungTogether(heard);
  const { seconds, together, roomDb, measure } = found;
  const { voice } = heard;
  if (together.length < leastTogether || !changesQuickly(voice, together)) {
    return { ...seconds, roomDb, sure: false };
  }
  return {
    ...seconds,
    roomDb,
    offsetDb: measure(together),
    overRoomDb: meanLevel(together.map((block) => voice[block])) - roomDb,
    sure: isVoiceThere(voice, found),
  };
};
