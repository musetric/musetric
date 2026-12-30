import { goalOverSingerDb } from '../voiceLevel/level.js';
import { followsLead } from './followsLead.js';
import { gatedLevel, levelOf, mean, meanLevel, powerOf } from './levels.es.js';
import { heardBlockSeconds } from './protocol.cross.js';

const silenceDb = -90;
const quietestUnderDb = 20;
const overRoomDb = 6;
const heldOverRoomDb = 9;
export const leastPauseBlocks = 5;
const quietBlocks = 3;
export const heldBlocks = 5;
const mostLostBlocks = 3;
const bumpDb = 10;
const bumpReach = 10;
const bumpMostBlocks = 4;
export const leastHeldSeconds = 2;

export const quantile = (values: readonly number[], share: number): number => {
  const sorted = values.toSorted((left, right) => left - right);
  const at = share * (sorted.length - 1);
  const low = Math.floor(at);
  const high = Math.min(sorted.length - 1, low + 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
};

const findQuietest = (levels: readonly number[]): number | undefined => {
  const loudness = gatedLevel(levels);
  return loudness === undefined ? undefined : loudness - quietestUnderDb;
};

const findSinging = (lead: readonly number[]): boolean[] => {
  const quietest = findQuietest(lead);
  return lead.map((level) => quietest !== undefined && level > quietest);
};

const findRoom = (
  voice: readonly number[],
  leadSings: readonly boolean[],
): number => {
  const heard = voice.filter((level) => level > silenceDb);
  if (heard.length === 0) {
    return silenceDb;
  }
  const pauses = voice.filter((_, block) => !leadSings[block]);
  const pausesAreCut =
    pauses.length >= leastPauseBlocks && quantile(pauses, 0.5) <= silenceDb;
  if (pausesAreCut) {
    return Math.max(silenceDb, (findQuietest(voice) ?? silenceDb) - overRoomDb);
  }
  const low = quantile(heard, 0.1);
  const heardPauses = pauses.filter((level) => level > silenceDb);
  if (heardPauses.length >= leastPauseBlocks) {
    return Math.min(quantile(heardPauses, 0.5), low + 3);
  }
  const lowest = voice.toSorted((left, right) => left - right);
  return Math.min(low, Math.max(silenceDb, lowest[quietBlocks - 1] ?? low));
};

const findRoomUnderEven = (
  voice: readonly number[],
  leadSings: readonly boolean[],
): number => {
  const pauses = voice.filter(
    (level, block) => !leadSings[block] && level > silenceDb,
  );
  return pauses.length >= leastPauseBlocks ? quantile(pauses, 0.1) : silenceDb;
};

const findBumps = (
  voice: readonly number[],
  sung: readonly boolean[],
): Set<number> => {
  const standsOut = voice.map((level, block) => {
    const from = Math.max(0, block - bumpReach);
    const around = voice
      .slice(from, block + bumpReach + 1)
      .filter(
        (_, index) =>
          sung[from + index] === true && Math.abs(from + index - block) > 2,
      );
    return around.length >= 5 && level > quantile(around, 0.75) + bumpDb;
  });
  const bumps = new Set<number>();
  for (let block = 0; block < voice.length; block += 1) {
    if (!standsOut[block]) {
      continue;
    }
    const start = block;
    while (standsOut[block + 1]) {
      block += 1;
    }
    if (block - start < bumpMostBlocks) {
      for (let touched = start - 1; touched <= block + 1; touched += 1) {
        bumps.add(touched);
      }
    }
  }
  return bumps;
};

const countHeldSeconds = (
  voice: readonly number[],
  leadSings: readonly boolean[],
  room: number,
): number => {
  let held = 0;
  let run = 0;
  let lost = 0;
  const endRun = () => {
    held += run >= heldBlocks ? run : 0;
    run = 0;
    lost = 0;
  };
  for (const [block, level] of voice.entries()) {
    if (leadSings[block] && level >= room + heldOverRoomDb) {
      run += 1;
      lost = 0;
    } else if (run > 0 && level <= silenceDb && lost < mostLostBlocks) {
      lost += 1;
    } else {
      endRun();
    }
  }
  endRun();
  return held * heardBlockSeconds;
};

export type HeardBlocks = {
  lead: readonly number[];
  voice: readonly number[];
};

type VoiceOverRoom = {
  room: number;
  heldSeconds: number;
};

const findVoiceOverRoom = (
  heard: HeardBlocks,
  leadSings: readonly boolean[],
): VoiceOverRoom => {
  const { lead, voice } = heard;
  const over = (room: number): VoiceOverRoom => ({
    room,
    heldSeconds: countHeldSeconds(voice, leadSings, room),
  });
  const usual = over(findRoom(voice, leadSings));
  return usual.heldSeconds < leastHeldSeconds && followsLead(lead, voice)
    ? over(Math.min(usual.room, findRoomUnderEven(voice, leadSings)))
    : usual;
};

export type TakeSeconds = {
  leadSeconds: number;
  sungSeconds: number;
  heldSeconds: number;
};

export type SungTogether = {
  seconds: TakeSeconds;
  together: readonly number[];
  pauses: readonly number[];
  roomDb: number;
  measure: (blocks: readonly number[]) => number;
};

export const findSungTogether = (heard: HeardBlocks): SungTogether => {
  const { lead, voice } = heard;
  const leadSings = findSinging(lead);
  const { room, heldSeconds } = findVoiceOverRoom(heard, leadSings);
  const sung = voice.map((level) => level >= room + overRoomDb);
  const bumps = findBumps(voice, sung);
  const together = lead.flatMap((_, block) =>
    leadSings[block] && sung[block] && !bumps.has(block) ? [block] : [],
  );
  const roomPower = powerOf(room);
  return {
    seconds: {
      leadSeconds: leadSings.filter(Boolean).length * heardBlockSeconds,
      sungSeconds: together.length * heardBlockSeconds,
      heldSeconds,
    },
    together,
    pauses: voice.filter((_, block) => !leadSings[block]),
    roomDb: room,
    measure: (blocks) =>
      levelOf(mean(blocks.map((block) => powerOf(voice[block]) - roomPower))) -
      meanLevel(blocks.map((block) => lead[block])) -
      goalOverSingerDb,
  };
};
