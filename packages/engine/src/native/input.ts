import { createControlledPromise } from '@musetric/utils';
import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import {
  type AudioThreadInput,
  takeEndTimeoutMs,
  type TakeStart,
} from '../player/input.js';
import { commandWords } from '../player/playerWords.cross.js';
import { type EngineProject } from '../project/index.js';
import { type NativeBridge } from './bridge.js';

const startWords = 0;
const songOutTimeoutMs = 20_000;

type HostedTake = {
  ended: Promise<void>;
  start: (words: number[]) => Promise<void>;
  cancel: () => void;
};

const hostTake = (
  bridge: NativeBridge,
  take: TakeStart,
  project: EngineProject,
): HostedTake => {
  const { takeId, projectId, recordingId, sampleRate } = take;
  const { tempo, transpose, octave, gainDb } = take;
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
  const start = {
    takeId,
    projectId,
    sampleRate,
    tempo,
    transpose,
    octave,
    gainDb,
  };
  project.followHostedTake(start);
  return {
    ended: ended.promise,
    start: async (words) =>
      bridge.startTake(words, {
        ...start,
        recordingId,
        frameCount: take.frameCount,
      }),
    cancel: () => {
      unlisten();
      project.endHostedTake({ takeId, kept: 'nothing', lostSeconds: 0 });
    },
  };
};

const hostLoopTry = (
  bridge: NativeBridge,
  take: TakeStart,
  project: EngineProject,
): HostedTake => {
  const { takeId, projectId, tempo, transpose, octave, gainDb } = take;
  const ended = createControlledPromise<void>();

  const readSung = async (startFrame: number) => {
    try {
      if (take.withoutSong) {
        await bridge.cleanLoopTry(takeId);
      }
      return {
        startFrame,
        samples: await bridge.readLoopTry(takeId),
        played: await bridge.takeLoopTrySong(takeId),
      };
    } catch (error) {
      console.error('The native engine did not give the try', error);
      return undefined;
    }
  };

  const unlisten = bridge.listen((event) => {
    if (event.type !== 'loopTryEnded' || event.takeId !== takeId) {
      return;
    }
    unlisten();
    const { startFrame, refusal, lostSeconds } = event;
    const reading =
      startFrame === undefined
        ? Promise.resolve(undefined)
        : readSung(startFrame);
    void reading.then((sung) => {
      project.endHostedLoopTry({ takeId, sung, refusal, lostSeconds });
      ended.resolve();
    });
  });
  project.followHostedLoopTry({
    takeId,
    projectId,
    tempo,
    transpose,
    octave,
    gainDb,
  });
  return {
    ended: ended.promise,
    start: async (words) => bridge.startLoopTry(words, projectId, takeId),
    cancel: unlisten,
  };
};

export const createNativeInput = (bridge: NativeBridge): AudioThreadInput => ({
  connect: (_microphone, gain) => {
    const setGain = (nextGain: number) => {
      bridge.setInputGain(nextGain).catch((error: unknown) => {
        console.error('The native engine did not take the gain', error);
      });
    };
    const ready = bridge.setInputGain(gain);
    return { ready, setGain, disconnect: () => undefined };
  },
  startTake: async (take, targets) => {
    const { project, playback } = targets;
    const host = take.pass ? hostLoopTry : hostTake;
    const hosted = host(bridge, take, project);
    try {
      await hosted.start(commandWords.startRecording(startWords, take));
    } catch (error) {
      hosted.cancel();
      throw error;
    }
    return async () => {
      await waitWithTimeout(playback.flushRecording(), takeEndTimeoutMs);
      await waitWithTimeout(
        hosted.ended,
        take.withoutSong ? songOutTimeoutMs : takeEndTimeoutMs,
      );
    };
  },
  keepLoopTries: (tryIds) => {
    bridge.keepLoopTries(tryIds).catch((error: unknown) => {
      console.error('The native engine did not let the tries go', error);
    });
  },
});
