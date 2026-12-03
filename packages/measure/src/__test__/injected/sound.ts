import { type MeasureCalls } from '../calls.js';
import { type PageHooks } from './hooks.js';
import { type MeasureLatency, readMeasureLatency } from './latency.js';
import { encodeSamples, joinSamples, wait } from './samples.js';
import { recordTemporaryTake } from './temporaryTake.js';

const readChunks = async (
  reader: ReadableStreamDefaultReader<AudioData>,
  parts: Float32Array[],
) => {
  for (
    let result = await reader.read();
    !result.done;
    result = await reader.read()
  ) {
    const samples = new Float32Array(result.value.numberOfFrames);
    result.value.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
    parts.push(samples);
    result.value.close();
  }
};

export type BrowserCapture = {
  sampleRate: number;
  label: string;
  settings: MediaTrackSettings;
  samples: string;
};

type TrackProcessorWindow = Window & {
  MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack }) => {
    readable: ReadableStream<AudioData>;
  };
};

export const captureBrowserMicrophone = async (
  hooks: PageHooks,
  options: MeasureCalls['browserCapture'],
): Promise<BrowserCapture> => {
  const { engine } = hooks;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
      sampleRate: engine.opened.sampleRate,
    },
  });
  const [track] = stream.getAudioTracks();
  const scope: TrackProcessorWindow = window;
  const TrackProcessor = scope.MediaStreamTrackProcessor;
  if (!TrackProcessor) {
    throw new Error('This browser has no MediaStreamTrackProcessor');
  }
  const reader = new TrackProcessor({ track }).readable.getReader();
  const parts: Float32Array[] = [];
  const reading = readChunks(reader, parts);
  hooks.notifyStarted();
  await wait(options.seconds * 1000);
  await reader.cancel();
  await reading;
  for (const streamTrack of stream.getTracks()) {
    streamTrack.stop();
  }
  return {
    sampleRate: track.getSettings().sampleRate ?? engine.opened.sampleRate,
    label: track.label,
    settings: track.getSettings(),
    samples: encodeSamples(joinSamples(parts)),
  };
};

export type SoundTake = {
  sampleRate: number;
  firstFrame: number;
  samples: string;
  latency: MeasureLatency;
};

export const recordSoundTake = async (
  hooks: PageHooks,
  options: MeasureCalls['take'],
): Promise<SoundTake> => {
  const { engine } = hooks;
  const { sampleRate } = engine.opened;
  const latency = readMeasureLatency(engine);
  const take = await recordTemporaryTake(hooks, {
    projectId: options.projectId,
    startFrame: Math.round(options.startSeconds * sampleRate),
    seconds: options.seconds,
    tempo: 1,
    songVolume: options.songVolume,
    metronome: false,
    output: 'aloud',
  });
  return {
    sampleRate,
    firstFrame: take.firstFrame,
    samples: encodeSamples(take.samples),
    latency,
  };
};
