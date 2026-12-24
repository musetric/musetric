import { z } from 'zod';
import { gainOfDb } from '../voiceLevel/level.js';

export const fullVoicePercent = 100;
export const mostVoicePercent = 150;

const fullVoiceDb = 9;
const storageKey = 'musetric.monitoring.voicePercent';

const voicePercentSchema = z.number().positive().max(mostVoicePercent);

export const loadVoicePercent = (): number => {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return fullVoicePercent;
    }
    const parsed = voicePercentSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fullVoicePercent;
  } catch (error) {
    console.error('Failed to load the voice in the headphones', error);
    return fullVoicePercent;
  }
};

export const keepVoicePercent = (percent: number) => {
  try {
    localStorage.setItem(storageKey, JSON.stringify(percent));
  } catch (error) {
    console.error('Failed to keep the voice in the headphones', error);
  }
};

export const monitorLevelOf = (gainDb: number, percent: number) =>
  (gainOfDb(gainDb + fullVoiceDb) * percent) / fullVoicePercent;
