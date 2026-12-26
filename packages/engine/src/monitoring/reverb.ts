import { z } from 'zod';

const storageKey = 'musetric.monitoring.reverb';

const firstPercent = 40;

const monitorReverbSchema = z.object({
  kind: z.enum(['room', 'plate', 'hall']),
  percent: z.number().min(0).max(100),
  audiblePercent: z.number().positive().max(100).default(firstPercent),
});

export type MonitorReverb = z.infer<typeof monitorReverbSchema>;

export const defaultMonitorReverb: MonitorReverb = {
  kind: 'room',
  percent: firstPercent,
  audiblePercent: firstPercent,
};

export const loadMonitorReverb = (): MonitorReverb => {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return defaultMonitorReverb;
    }
    const parsed = monitorReverbSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : defaultMonitorReverb;
  } catch (error) {
    console.error('Failed to load the reverb of the voice', error);
    return defaultMonitorReverb;
  }
};

export const keepMonitorReverb = (reverb: MonitorReverb) => {
  try {
    localStorage.setItem(storageKey, JSON.stringify(reverb));
  } catch (error) {
    console.error('Failed to keep the reverb of the voice', error);
  }
};
