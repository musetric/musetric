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

type TriedVoice = { input: string; voice: KeptVoice };

export type VoiceLevelStore = {
  find: (input: string) => KeptVoice | undefined;
  isKept: (input: string) => boolean;
  tryOut: (input: string, voice: KeptVoice) => void;
  endTrial: () => void;
  keep: (input: string, voice: KeptVoice) => void;
  forget: (input: string) => void;
  isEmpty: () => boolean;
};

export const createVoiceLevelStore = (): VoiceLevelStore => {
  const entries = load();
  let tried: TriedVoice | undefined = undefined;

  const put = (input: string, voice: KeptVoice | undefined) => {
    if (tried?.input === input) {
      tried = undefined;
    }
    entries[input] = voice;
    try {
      localStorage.setItem(voiceLevelStorageKey, JSON.stringify(entries));
    } catch (error) {
      console.error('Failed to keep the voice of the microphone', error);
    }
  };

  return {
    find: (input) => (tried?.input === input ? tried.voice : entries[input]),
    isKept: (input) => entries[input] !== undefined,
    tryOut: (input, voice) => {
      tried = { input, voice };
    },
    endTrial: () => {
      tried = undefined;
    },
    isEmpty: () => Object.values(entries).every((voice) => voice === undefined),
    keep: put,
    forget: (input) => {
      put(input, undefined);
    },
  };
};
