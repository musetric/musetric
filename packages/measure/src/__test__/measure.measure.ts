import { inject, it } from 'vitest';
import { runAnswers } from './driver/measureAnswers.js';
import { runCleaning } from './driver/measureCleaning.js';
import { runCursor } from './driver/measureCursor.js';
import { runDelay } from './driver/measureDelay.js';
import { runFailure } from './driver/measureFailure.js';
import { runFrame } from './driver/measureFrame.js';
import { runGestures } from './driver/measureGestures.js';
import { runLoad } from './driver/measureLoad.js';
import { runMonitor } from './driver/measureMonitor.js';
import { runPlays } from './driver/measurePlays.js';
import { runPresses } from './driver/measurePresses.js';
import { runSeek } from './driver/measureSeek.js';
import { runSound } from './driver/measureSound.js';
import { runSpeaker } from './driver/measureSpeaker.js';
import { runTiming } from './driver/measureTiming.js';
import { runTries } from './driver/measureTries.js';
import { runVoice } from './driver/measureVoice.js';
import { type MeasureCommand, type MeasureRequest } from './driver/session.js';

declare module 'vitest' {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface ProvidedContext {
    measureRequest?: MeasureRequest;
  }
}

const commands: Record<
  MeasureCommand,
  (request: MeasureRequest) => Promise<void>
> = {
  timing: runTiming,
  delay: runDelay,
  sound: runSound,
  cursor: runCursor,
  failure: runFailure,
  seek: runSeek,
  frame: runFrame,
  gestures: runGestures,
  presses: runPresses,
  tries: runTries,
  plays: runPlays,
  load: runLoad,
  answers: runAnswers,
  monitor: runMonitor,
  voice: runVoice,
  speaker: runSpeaker,
  cleaning: runCleaning,
};

it('runs the measure command', async () => {
  const request = inject('measureRequest');
  if (!request) {
    return;
  }
  await commands[request.command](request);
});
