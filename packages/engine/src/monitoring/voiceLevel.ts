import { z } from 'zod';
import { type MeasuredVoice } from './protocol.js';

export const mostVoiceLevel = 32;
export const defaultVoiceLevel = 8;
export const leastSungSeconds = 3;
export const songLoudnessDb = -14;
export const voiceUnderSongDb = 3;

const storageKey = 'musetric.monitoring.voiceLevelByInput';

const voiceLevelSchema = z.object({
  balance: z.number().positive().max(mostVoiceLevel),
  level: z.number().positive().max(mostVoiceLevel),
  calibrated: z.boolean(),
});

export type VoiceLevel = z.infer<typeof voiceLevelSchema>;

export const uncalibratedVoiceLevel: VoiceLevel = {
  balance: defaultVoiceLevel,
  level: defaultVoiceLevel,
  calibrated: false,
};

export type VoiceLevelMeasure =
  | { kind: 'short'; sungSeconds: number }
  | { kind: 'measured'; level: number; wantedLevel: number };

export const measureVoiceLevel = (voice: MeasuredVoice): VoiceLevelMeasure => {
  if (voice.sungSeconds < leastSungSeconds) {
    return { kind: 'short', sungSeconds: voice.sungSeconds };
  }
  const wantedLevel =
    10 ** ((songLoudnessDb - voiceUnderSongDb - voice.loudnessDb) / 20);
  return {
    kind: 'measured',
    level: Math.min(wantedLevel, mostVoiceLevel),
    wantedLevel,
  };
};

export const decibelsOfLevel = (balance: number, level: number) =>
  20 * Math.log10(level / balance);

export const levelOfDecibels = (balance: number, decibels: number) =>
  Math.min(balance * 10 ** (decibels / 20), mostVoiceLevel);

const load = (): Partial<Record<string, VoiceLevel>> => {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return {};
    }
    const parsed = z.record(z.string(), z.unknown()).safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed.data).flatMap((entry) => {
        const [route, value] = entry;
        const level = voiceLevelSchema.safeParse(value);
        return level.success ? [[route, level.data]] : [];
      }),
    );
  } catch (error) {
    console.error('Failed to load the levels of the voice', error);
    return {};
  }
};

export type VoiceLevelStore = {
  find: (route: string) => VoiceLevel;
  set: (route: string, value: VoiceLevel) => void;
};

export const createVoiceLevelStore = (): VoiceLevelStore => {
  const entries = load();
  return {
    find: (route) => entries[route] ?? uncalibratedVoiceLevel,
    set: (route, value) => {
      entries[route] = value;
      try {
        localStorage.setItem(storageKey, JSON.stringify(entries));
      } catch (error) {
        console.error('Failed to keep the level of the voice', error);
      }
    },
  };
};
