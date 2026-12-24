import { z } from 'zod';

export const voiceLevelStorageKey = 'musetric.microphone.voiceByInput';

const entriesSchema = z.record(z.string(), z.object({ voiceDb: z.number() }));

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
  find: (input: string) => number | undefined;
  keep: (input: string, voiceDb: number | undefined) => void;
};

export const createVoiceLevelStore = (): VoiceLevelStore => {
  const entries = load();
  return {
    find: (input) => entries[input]?.voiceDb,
    keep: (input, voiceDb) => {
      entries[input] = voiceDb === undefined ? undefined : { voiceDb };
      try {
        localStorage.setItem(voiceLevelStorageKey, JSON.stringify(entries));
      } catch (error) {
        console.error('Failed to keep the voice of the microphone', error);
      }
    },
  };
};
