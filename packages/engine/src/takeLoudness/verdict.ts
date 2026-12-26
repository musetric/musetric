import { type api } from '@musetric/api';
import { heardBlockSeconds, type HeardRun } from './protocol.cross.js';

const silentDb = -120;
const silenceDb = -90;
const quietestUnderDb = 20;
const overRoomDb = 6;
const heldOverRoomDb = 9;
const leastPauseBlocks = 5;
const heldBlocks = 5;
const mostLostBlocks = 3;
const leastHeldSeconds = 2;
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
const bumpDb = 10;
const bumpReach = 10;
const bumpMostBlocks = 4;
const fullScaleDb = -0.1;
const leastBrokenBlocks = 3;
const brokenWithinBlocks = 100;

const powerOf = (db: number) => 10 ** (db / 10);

const levelOf = (power: number) =>
  power > 0 ? 10 * Math.log10(power) : silentDb;

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const meanLevel = (values: readonly number[]) =>
  levelOf(mean(values.map(powerOf)));

const quantile = (values: readonly number[], share: number): number => {
  const sorted = values.toSorted((left, right) => left - right);
  const at = share * (sorted.length - 1);
  const low = Math.floor(at);
  const high = Math.min(sorted.length - 1, low + 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
};

const findQuietest = (levels: readonly number[]): number | undefined => {
  const loud = levels.filter((level) => level > silenceDb + 20);
  if (loud.length === 0) {
    return undefined;
  }
  const gate = meanLevel(loud) - 10;
  return meanLevel(loud.filter((level) => level > gate)) - quietestUnderDb;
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
  return heardPauses.length >= leastPauseBlocks
    ? Math.min(quantile(heardPauses, 0.5), low + 3)
    : low;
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
  const middle = mean(windows);
  const spread = Math.sqrt(
    windows.reduce((sum, value) => sum + (value - middle) ** 2, 0) /
      Math.max(1, windows.length - 1),
  );
  const onItsSide = windows.filter(
    (value) =>
      Math.sign(value) === Math.sign(offsetDb) &&
      Math.abs(value) >= audibleDb / 2,
  );
  return (
    Math.abs(offsetDb) >= audibleDb &&
    Math.abs(offsetDb) >= (doubt * spread) / Math.sqrt(windows.length) &&
    onItsSide.length / windows.length >= sameSide
  );
};

export type TakeLoudnessKind =
  'none' | 'short' | 'fine' | 'steady' | 'uneven' | 'far';

export type TakeLoudnessOffset = {
  offsetDb: number;
  leastDb: number;
  mostDb: number;
};

export type TakeLoudness = {
  kind: TakeLoudnessKind;
  leadSeconds: number;
  sungSeconds: number;
  heldSeconds: number;
  offset?: TakeLoudnessOffset;
};

export type HeardBlocks = {
  lead: readonly number[];
  voice: readonly number[];
};

export const judgeTakeLoudness = (
  heard: HeardBlocks,
  leastOffsetSeconds = leastFarSeconds,
): TakeLoudness => {
  const { lead, voice } = heard;
  const leadSings = findSinging(lead);
  const room = findRoom(voice, leadSings);
  const sung = voice.map((level) => level >= room + overRoomDb);
  const bumps = findBumps(voice, sung);
  const together = lead.flatMap((_, block) =>
    leadSings[block] && sung[block] && !bumps.has(block) ? [block] : [],
  );
  const sungSeconds = together.length * heardBlockSeconds;
  const leadSeconds = leadSings.filter(Boolean).length * heardBlockSeconds;
  const heldSeconds = countHeldSeconds(voice, leadSings, room);
  const seconds = { leadSeconds, sungSeconds, heldSeconds };
  const isEmpty =
    leadSeconds >= leastLeadSeconds && heldSeconds < leastHeldSeconds;
  if (sungSeconds < leastOffsetSeconds) {
    return { kind: isEmpty ? 'none' : 'short', ...seconds };
  }

  const roomPower = powerOf(room);
  const measure = (blocks: readonly number[]) =>
    levelOf(mean(blocks.map((block) => powerOf(voice[block]) - roomPower))) -
    meanLevel(blocks.map((block) => lead[block]));
  const offsetDb = measure(together);
  if (isEmpty && offsetDb <= -farDb) {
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
