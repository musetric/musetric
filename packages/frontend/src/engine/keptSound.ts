import { z } from 'zod';
import { createSessionValue } from '../common/sessionValue.js';

const volumesSchema = z.object({
  lead: z.number(),
  backing: z.number(),
  instrumental: z.number(),
  recording: z.number(),
});

export const keptSound = createSessionValue(
  'musetric.sound',
  z.object({
    trackVolumes: volumesSchema,
    audibleTrackVolumes: volumesSchema,
    metronomeEnabled: z.boolean(),
    singerVoice: z.enum(['original', 'shifted']),
  }),
);
