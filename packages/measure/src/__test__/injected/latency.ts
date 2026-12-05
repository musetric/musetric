import {
  classifyAudioOutputDevice,
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import {
  type Engine,
  type EngineKind,
  getOutputLatencyFrameCount,
  getRecordingLatencyFrameCount,
  isPlaying,
} from '@musetric/engine';
import { type PageHooks } from './hooks.js';
import { setOutput } from './output.js';
import { wait } from './samples.js';

const previewSettleMs = 3000;
const calibrationSettleMs = 1500;

export type MeasureLatency = {
  engine: EngineKind;
  calibrates: boolean;
  sampleRate: number;
  latencySource: string;
  latencyDevicePairKey?: string;
  reportedOutputFrameCount: number;
  outputFrameCount: number;
  recordingFrameCount: number;
  timedRoundTripFrameCount?: number;
  inputLabel?: string;
  outputLabel?: string;
  outputKind: string;
};

export const readMeasureLatency = (engine: Engine): MeasureLatency => {
  const state = engine.store.get();
  const input = resolveAudioInputDevice(state.audioDevices, {
    explicitDeviceId: state.microphoneDeviceId,
  });
  const output = resolveAudioOutputDevice(state.audioDevices, {
    explicitDeviceId: state.audioOutputDeviceId,
  });
  return {
    engine: engine.opened.engine,
    calibrates: engine.supports('recording'),
    sampleRate: engine.opened.sampleRate,
    latencySource: state.latencySource,
    latencyDevicePairKey: state.latencyDevicePairKey,
    reportedOutputFrameCount: state.outputLatencyFrameCount,
    outputFrameCount: getOutputLatencyFrameCount(state),
    recordingFrameCount: getRecordingLatencyFrameCount(state),
    timedRoundTripFrameCount: state.timedRoundTripFrameCount,
    inputLabel: input?.label,
    outputLabel: output?.label,
    outputKind: output ? classifyAudioOutputDevice(output) : 'unknown',
  };
};

export type MeasureCalibration = {
  calibrated: boolean;
  error?: string;
  latency: MeasureLatency;
};

export const calibrate = async (
  hooks: PageHooks,
): Promise<MeasureCalibration> => {
  const { engine } = hooks;
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  await setOutput(hooks, 'aloud');
  const closePreview = engine.calibration.openPreview();
  try {
    await wait(previewSettleMs);
    const calibrated = await engine.calibration.calibrate();
    await wait(calibrationSettleMs);
    return {
      calibrated,
      error: engine.store.get().calibrationError,
      latency: readMeasureLatency(engine),
    };
  } finally {
    closePreview();
  }
};
