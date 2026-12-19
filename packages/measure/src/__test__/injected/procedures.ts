import { type MeasureCalls } from '../calls.js';
import { readAnswers } from './answers.js';
import { measureCleaning } from './cleaning.js';
import { measureCursor } from './cursor.js';
import { measureDelayTake } from './delay.js';
import { dispatchInput } from './dispatch.js';
import { measureFailure, measureRecovery } from './failure.js';
import { createFrameRuns } from './frame.js';
import { measureGesture } from './gesture.js';
import { type PageHooks } from './hooks.js';
import { type InputBridge } from './input.js';
import { calibrate, readMeasureLatency } from './latency.js';
import { measureLoopLoad } from './loopLoad.js';
import { measureMonitor } from './monitor.js';
import { createPlayRuns } from './plays.js';
import { measurePresses } from './presses.js';
import { openProject } from './project.js';
import { epochNow } from './samples.js';
import { measureSeek } from './seek.js';
import { captureBrowserMicrophone, recordSoundTake } from './sound.js';
import { measureSpeakerTakes } from './speaker.js';
import { measureTimingTake } from './timing.js';
import { measureLoopTries } from './tries.js';
import { measureVoiceLevel } from './voiceLevel.js';

type RunCalls = Omit<MeasureCalls, 'open'>;

export type MeasureProcedures = {
  [Name in keyof RunCalls]: (call: RunCalls[Name]) => unknown;
};

export const createProcedures = (
  hooks: PageHooks,
  input: InputBridge,
): MeasureProcedures => {
  const { engine } = hooks;
  const frameRuns = createFrameRuns(hooks);
  const playRuns = createPlayRuns(hooks, input.send);
  return {
    openProject: async (call) => openProject(engine, call.projectId),
    latency: () => readMeasureLatency(engine),
    calibrate: async () => calibrate(hooks),
    timing: async (call) => measureTimingTake(hooks, call),
    delay: async (call) => measureDelayTake(hooks, call),
    cursor: async (call) => measureCursor(hooks, call, input.send),
    seek: async (call) => measureSeek(hooks, call),
    failure: async (call) => measureFailure(hooks, call),
    recovery: async () => measureRecovery(hooks),
    frameStart: frameRuns.start,
    frameStop: frameRuns.stop,
    frameShow: frameRuns.show,
    now: epochNow,
    browserCapture: async (call) => captureBrowserMicrophone(hooks, call),
    take: async (call) => recordSoundTake(hooks, call),
    tries: async (call) => measureLoopTries(hooks, call, input.send),
    loopLoad: async (call) => measureLoopLoad(hooks, call),
    plays: playRuns,
    answers: (call) => readAnswers(call.forget),
    monitor: async (call) => measureMonitor(hooks, call),
    voiceLevel: async (call) => measureVoiceLevel(hooks, call, input.send),
    speaker: async (call) => measureSpeakerTakes(hooks, call, input.send),
    cleaning: async (call) => measureCleaning(hooks, call, input.send),
    gesture: async (call) => measureGesture(hooks, call, input.send),
    presses: async (call) => measurePresses(hooks, call),
    inputDone: (call) => {
      input.finish(call.id);
    },
    dispatch: async (call) => dispatchInput(call.input, call.pointerType),
    reload: () => {
      setTimeout(() => {
        location.reload();
      }, 0);
    },
  };
};

export const runProcedure = <Name extends keyof MeasureProcedures>(
  procedures: MeasureProcedures,
  name: Name,
  call: RunCalls[Name],
): unknown => procedures[name](call);
