import { z } from 'zod';
import { type VoiceLevelAudio } from '../voiceLevel/audio.js';
import { call } from './bridge.js';

const heardVoiceSchema = z.object({
  floorDb: z.number(),
  loudnessDb: z.number().optional(),
  overFloorDb: z.number().optional(),
  sungSeconds: z.number(),
  singingSeconds: z.number(),
  lostSeconds: z.number(),
});

export const createNativeVoiceLevel = (
  takesOutSong: boolean,
): VoiceLevelAudio => ({
  takesOutSong,
  listen: async () => {
    await call('start_voice_level');
    return {
      sing: () => {
        call('sing_voice_level').catch((error: unknown) => {
          console.error(
            'The native engine did not hear the singing begin',
            error,
          );
        });
      },
      finish: async () =>
        heardVoiceSchema.parse(await call('finish_voice_level')),
    };
  },
});
