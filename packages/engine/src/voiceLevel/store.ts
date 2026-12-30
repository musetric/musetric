import { z } from 'zod';
import { goalOverSingerDb, type KeptVoice } from './level.js';

export const voiceLevelStorageKey = 'musetric.microphone.voiceByInput';

type Entry = KeptVoice & { goalDb: number };

const measureFromGoal = (entry: Entry): Entry => {
  const { voiceDb, asideDb, goalDb } = entry;
  const kept = { voiceDb, asideDb, goalDb: goalOverSingerDb };
  if (voiceDb === undefined || !asideDb) {
    return kept;
  }
  const movedDb = goalOverSingerDb - goalDb;
  return { ...kept, voiceDb: voiceDb - movedDb, asideDb: asideDb - movedDb };
};

const entriesSchema = z.record(
  z.string(),
  z
    .object({
      voiceDb: z.number().optional(),
      asideDb: z.number().optional(),
      goalDb: z.number().default(0),
    })
    .transform(measureFromGoal),
);

type Entries = Partial<z.infer<typeof entriesSchema>>;

const load = (): Entries => {
  try {
    const raw = localStorage.getItem(voiceLevelStorageKey);
    return raw ? entriesSchema.parse(JSON.parse(raw)) : {};
  } catch (error) {
    console.error('Failed to load the voice of the microphones', error);
    return {};
  }
};

export type VoiceLevelStore = {
  find: (input: string) => KeptVoice | undefined;
  isKept: (input: string) => boolean;
  keep: (input: string, voice: KeptVoice) => void;
  forgetAll: () => void;
  hide: (input: string) => () => void;
  isEmpty: () => boolean;
};

export const createVoiceLevelStore = (): VoiceLevelStore => {
  let entries = load();
  let hidden: string | undefined = undefined;

  const find = (input: string) =>
    input === hidden ? undefined : entries[input];

  const persist = () => {
    try {
      localStorage.setItem(voiceLevelStorageKey, JSON.stringify(entries));
    } catch (error) {
      console.error('Failed to keep the voice of the microphone', error);
    }
  };

  return {
    find,
    isKept: (input) => find(input) !== undefined,
    isEmpty: () => Object.keys(entries).length === 0,
    keep: (input, voice) => {
      entries[input] = { ...voice, goalDb: goalOverSingerDb };
      if (input === hidden) {
        hidden = undefined;
      }
      persist();
    },
    forgetAll: () => {
      entries = {};
      hidden = undefined;
      persist();
    },
    hide: (input) => {
      hidden = input;
      return () => {
        hidden = undefined;
      };
    },
  };
};
