import { createControlledPromise } from '@musetric/utils';
import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type AudioThreadInput, takeEndTimeoutMs } from '../player/input.js';
import { commandWords } from '../player/playerWords.cross.js';
import { type NativeBridge } from './bridge.js';

const startWords = 0;

export const createNativeInput = (bridge: NativeBridge): AudioThreadInput => ({
  connect: (_microphone, gain) => {
    const setGain = (nextGain: number) => {
      bridge.setInputGain(nextGain).catch((error: unknown) => {
        console.error('The native engine did not take the gain', error);
      });
    };
    setGain(gain);
    return { setGain, disconnect: () => undefined };
  },
  startTake: async (take, targets) => {
    const { project, playback } = targets;
    const { takeId, projectId, recordingId, sampleRate } = take;
    const { tempo, transpose, octave } = take;
    if (take.pass) {
      throw new Error('The native engine records no try of a loop yet');
    }
    if (recordingId === undefined) {
      throw new Error('The project has no active recording');
    }
    const ended = createControlledPromise<void>();
    const unlisten = bridge.listen((event) => {
      if (event.type === 'takeEnded' && event.takeId === takeId) {
        unlisten();
        project.endHostedTake(event);
        ended.resolve();
      }
    });
    const format = { sampleRate, tempo, transpose, octave };
    project.followHostedTake({ takeId, projectId, ...format });
    try {
      await bridge.startTake(commandWords.startRecording(startWords, take), {
        takeId,
        projectId,
        recordingId,
        frameCount: take.frameCount,
        ...format,
      });
    } catch (error) {
      unlisten();
      project.endHostedTake({ takeId, kept: 'nothing', lostSeconds: 0 });
      throw error;
    }
    return async () => {
      await waitWithTimeout(playback.flushRecording(), takeEndTimeoutMs);
      await waitWithTimeout(ended.promise, takeEndTimeoutMs);
    };
  },
});
