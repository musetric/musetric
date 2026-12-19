import { z } from 'zod';
import { gainOfDb } from '../voiceLevel/level.js';

export const mostBoostDb = 18;
export const mostVoicePercent = 200;

const storageKey = 'musetric.monitoring.voiceGain';

const headphonesSchema = z.object({
  boostDb: z.number().int().min(0).max(mostBoostDb),
  percent: z.number().min(0).max(mostVoicePercent),
});

export type Headphones = z.infer<typeof headphonesSchema>;

export const defaultHeadphones: Headphones = { boostDb: 6, percent: 100 };

export const loadHeadphones = (): Headphones => {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return defaultHeadphones;
    }
    const parsed = headphonesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : defaultHeadphones;
  } catch (error) {
    console.error('Failed to load the voice in the headphones', error);
    return defaultHeadphones;
  }
};

export const keepHeadphones = (headphones: Headphones) => {
  try {
    localStorage.setItem(storageKey, JSON.stringify(headphones));
  } catch (error) {
    console.error('Failed to keep the voice in the headphones', error);
  }
};

export const monitorLevelOf = (gainDb: number, headphones: Headphones) =>
  (gainOfDb(gainDb + headphones.boostDb) * headphones.percent) / 100;
