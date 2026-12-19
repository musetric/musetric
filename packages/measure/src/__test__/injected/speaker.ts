import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import {
  type Engine,
  getCalibrationNeeded,
  getOutputDeviceId,
  isPlaying,
  isRecording,
} from '@musetric/engine';
import axios from 'axios';
import { type MeasureCalls } from '../calls.js';
import { type SpeakerRun } from '../speakerRun.js';
import {
  findPlaybackButton,
  findRecordButton,
  readNotices,
  tapAt,
} from './controls.js';
import { type PageHooks } from './hooks.js';
import { type InputBridge } from './input.js';
import { setOutput } from './output.js';
import { waitForProject } from './project.js';
import { watchProtocol } from './protocol.js';
import { epochNow, wait, waitUntil } from './samples.js';
import {
  applySettings,
  saveSettings,
  withTemporaryRecording,
} from './temporaryTake.js';

const startMs = 3000;
const stopMs = 3000;
const plugMs = 60_000;
const settleMs = 2500;

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const readOutput = (engine: Engine) => {
  const state = engine.store.get();
  const deviceId = getOutputDeviceId(state);
  const device = state.audioDevices.find(
    (found) => found.kind === 'audiooutput' && found.deviceId === deviceId,
  );
  return device?.label ?? deviceId ?? 'the default output';
};

type SpeakerSteps = {
  hooks: PageHooks;
  input: InputBridge['send'];
  seconds: number;
};

const stopTake = async (steps: SpeakerSteps) => {
  const { hooks, input } = steps;
  const { engine } = hooks;
  await input(tapAt(findPlaybackButton(true)));
  if (!(await waitUntil(() => !isRecording(engine.store.get()), stopMs))) {
    throw new Error('A tap on Stop did not end the take');
  }
};

type SpeakerTake = SpeakerRun['takes'][number];

const recordTake = async (
  steps: SpeakerSteps,
  endedBy: 'stop' | 'output',
): Promise<SpeakerTake> => {
  const { engine } = steps.hooks;
  const output = readOutput(engine);
  await steps.input(tapAt(findRecordButton()));
  const since = epochNow();
  const started = await waitUntil(
    () => isRecording(engine.store.get()),
    startMs,
  );
  const seconds = () => (epochNow() - since) / 1000;
  if (!started) {
    return { output, endedBy: 'refused', seconds: 0, notice: readNotices() };
  }
  if (endedBy === 'output') {
    const ended = await waitUntil(
      () => !isRecording(engine.store.get()),
      plugMs,
    );
    if (!ended) {
      await stopTake(steps);
      throw new Error(
        `No other output took over in ${plugMs / 1000} s of the first take: plug in headphones while it records`,
      );
    }
    return { output, endedBy, seconds: seconds(), notice: readNotices() };
  }
  await wait(steps.seconds * 1000);
  await stopTake(steps);
  return { output, endedBy, seconds: seconds(), notice: readNotices() };
};

const readMarks = async (
  projectId: number,
  recordingId: number,
): Promise<SpeakerRun['pieces']> => {
  const { pieces } = await requestWithAxios(
    axios,
    api.audio.recordingPieces.base,
    { params: { projectId, recordingId } },
  );
  return pieces.map((piece) => ({
    songStartFrame: piece.songStartFrame,
    frameCount: piece.frameCount,
    songReachesMicrophone: piece.songReachesMicrophone,
  }));
};

export const measureSpeakerTakes = async (
  hooks: PageHooks,
  options: MeasureCalls['speaker'],
  input: InputBridge['send'],
): Promise<SpeakerRun> => {
  const { engine } = hooks;
  const { projectId, plug } = options;
  await waitForProject(engine);
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  const calibrationSkipped = getCalibrationNeeded(engine.store.get());
  const saved = saveSettings(engine);
  const finishProtocol = watchProtocol(hooks);
  const undoSkip = calibrationSkipped ? hooks.skipCalibration() : undefined;
  const steps = { hooks, input, seconds: options.seconds };
  const run: Omit<SpeakerRun, 'protocol'> = {
    plug,
    calibrationSkipped,
    takes: [],
    pieces: [],
    sampleRate: engine.opened.sampleRate,
  };
  try {
    await withTemporaryRecording(engine, projectId, async (recordingId) => {
      try {
        await setOutput(hooks, 'silent');
        run.takes.push(await recordTake(steps, plug ? 'output' : 'stop'));
        if (plug) {
          await wait(settleMs);
          run.takes.push(await recordTake(steps, 'stop'));
        }
        await wait(settleMs);
        run.pieces = await readMarks(projectId, recordingId);
      } catch (error) {
        run.failed = describe(error);
      }
    });
  } finally {
    undoSkip?.();
    applySettings(engine, saved);
  }
  return { ...run, protocol: await finishProtocol() };
};
