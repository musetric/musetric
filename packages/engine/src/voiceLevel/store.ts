import { z } from 'zod';
import { leastGainDb, mostGainDb, takeLoudnessDb } from './level.js';

export const voiceLevelStorageKey = 'musetric.voiceLevel.byInput';
export const monitorLevelStorageKey = 'musetric.monitoring.voiceLevelByInput';

const monitorVoiceDb = -5;
const mostMonitorBalance = 32;

const keptSchema = z.object({
  gainDb: z.number().min(leastGainDb).max(mostGainDb),
});

const monitorLevelSchema = z.object({
  balance: z.number().positive(),
  calibrated: z.boolean(),
});

const readEntries = (key: string): Record<string, unknown> | undefined => {
  const raw = localStorage.getItem(key);
  if (!raw) {
    return undefined;
  }
  const parsed = z.record(z.string(), z.unknown()).safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : {};
};

type Kept = z.infer<typeof keptSchema>;

type Entries = Partial<Record<string, Kept>>;

const keepValid = (entries: Record<string, unknown>): Entries =>
  Object.fromEntries(
    Object.entries(entries).flatMap((entry) => {
      const [input, value] = entry;
      const kept = keptSchema.safeParse(value);
      return kept.success ? [[input, kept.data]] : [];
    }),
  );

const fromMonitorLevels = (entries: Record<string, unknown>): Entries =>
  Object.fromEntries(
    Object.entries(entries).flatMap((entry) => {
      const [input, value] = entry;
      const level = monitorLevelSchema.safeParse(value);
      if (
        !level.success ||
        !level.data.calibrated ||
        level.data.balance >= mostMonitorBalance
      ) {
        return [];
      }
      const loudnessDb = monitorVoiceDb - 20 * Math.log10(level.data.balance);
      const gainDb = Math.min(
        mostGainDb,
        Math.max(leastGainDb, takeLoudnessDb - loudnessDb),
      );
      return [[input, { gainDb }]];
    }),
  );

const save = (entries: Entries) => {
  localStorage.setItem(voiceLevelStorageKey, JSON.stringify(entries));
};

const load = (): Entries => {
  try {
    const kept = readEntries(voiceLevelStorageKey);
    if (kept) {
      return keepValid(kept);
    }
    const monitored = readEntries(monitorLevelStorageKey);
    if (!monitored) {
      return {};
    }
    const carried = fromMonitorLevels(monitored);
    save(carried);
    localStorage.removeItem(monitorLevelStorageKey);
    return carried;
  } catch (error) {
    console.error('Failed to load the voice levels', error);
    return {};
  }
};

export type VoiceLevelStore = {
  find: (input: string) => number | undefined;
  keep: (input: string, gainDb: number) => void;
};

export const createVoiceLevelStore = (): VoiceLevelStore => {
  const entries = load();
  return {
    find: (input) => entries[input]?.gainDb,
    keep: (input, gainDb) => {
      entries[input] = { gainDb };
      try {
        save(entries);
      } catch (error) {
        console.error('Failed to keep the voice level', error);
      }
    },
  };
};
