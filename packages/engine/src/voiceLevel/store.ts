import { z } from 'zod';
import { type KeptVoice } from './level.js';

export const voiceLevelStorageKey = 'musetric.microphone.voiceByInput';

const entriesSchema = z.record(
  z.string(),
  z.object({
    voiceDb: z.number().optional(),
    asideDb: z.number().optional(),
  }),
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
  forget: (input: string) => void;
  hide: (input: string) => () => void;
  isEmpty: () => boolean;
};

export const createVoiceLevelStore = (): VoiceLevelStore => {
  const entries = load();
  let hidden: string | undefined = undefined;

  const find = (input: string) =>
    input === hidden ? undefined : entries[input];

  const put = (input: string, voice: KeptVoice | undefined) => {
    entries[input] = voice;
    if (input === hidden) {
      hidden = undefined;
    }
    try {
      localStorage.setItem(voiceLevelStorageKey, JSON.stringify(entries));
    } catch (error) {
      console.error('Failed to keep the voice of the microphone', error);
    }
  };

  return {
    find,
    isKept: (input) => find(input) !== undefined,
    isEmpty: () => Object.values(entries).every((voice) => voice === undefined),
    keep: put,
    forget: (input) => {
      put(input, undefined);
    },
    hide: (input) => {
      hidden = input;
      return () => {
        hidden = undefined;
      };
    },
  };
};
