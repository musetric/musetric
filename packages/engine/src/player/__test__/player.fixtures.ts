import { type StemType, stemTypes } from '@musetric/audio/es';
import { createRecordingStream } from '../../project/recordingStream.worker.js';
import { type ObserveOutputBreak } from '../outputBreak.worklet.js';
import {
  type LiveTakeChunk,
  playerChannel,
  playerDataChannel,
  stemTracks,
} from '../protocol.cross.js';
import { recordingStreamChannel } from '../recordingStream.cross.js';
import { createPlayerRuntime } from '../runtime.worklet.js';
import { loadStretch } from './stretchModule.js';

export const rate = 48000;
export const blockSize = 128;
export const timingTolerance = rate * 0.003;
export const burstSeconds = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
export const burstLength = 480;
export const loopbackLevel = 0.5;
export const tryPlan = {
  startFrame: -2 * rate,
  sungFrame: 2.5 * rate,
};
export const sungTry = { id: 'sung', startFrame: rate, frameCount: rate };
const fadeFrameCount = 256;
const songSeconds = 8;
const burstFrequency = 1000;
const burstEnergyFloor = 0.01;

export const settle = async (): Promise<void> => {
  for (let index = 0; index < 4; index += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

const writeBurst = (target: Float32Array, start: number): void => {
  for (let index = 0; index < burstLength; index += 1) {
    const window = Math.sin((Math.PI * index) / burstLength) ** 2;
    target[start + index] =
      window * Math.sin((2 * Math.PI * burstFrequency * index) / rate);
  }
};

export const burstTrack = (
  seconds: readonly number[],
  length: number,
): Float32Array<ArrayBuffer> => {
  const track = new Float32Array(length);
  for (const second of seconds) {
    writeBurst(track, Math.round(second * rate));
  }
  return track;
};

export const burstCenters = (signal: Float32Array): number[] => {
  const centers: number[] = [];
  let weight = 0;
  let moment = 0;
  let quiet = 0;
  for (let index = 0; index < signal.length; index += 1) {
    const energy = signal[index] ** 2;
    if (energy > burstEnergyFloor) {
      weight += energy;
      moment += energy * index;
      quiet = 0;
    } else if (weight > 0 && (quiet += 1) > burstLength) {
      centers.push(moment / weight);
      weight = 0;
      moment = 0;
    }
  }
  return centers;
};

export const nearestError = (
  value: number,
  targets: readonly number[],
): number =>
  targets.reduce(
    (best, target) =>
      Math.abs(value - target) < Math.abs(best) ? value - target : best,
    Number.POSITIVE_INFINITY,
  );

export type TakeRun = {
  startFrame: number;
  chunks: LiveTakeChunk[];
};

export const toRuns = (chunks: readonly LiveTakeChunk[]): TakeRun[] => {
  const runs: TakeRun[] = [];
  for (const chunk of chunks) {
    const last = runs.at(-1);
    if (last && chunk.offset > 0 && last.startFrame === chunk.startFrame) {
      last.chunks.push(chunk);
    } else {
      runs.push({ startFrame: chunk.startFrame, chunks: [chunk] });
    }
  }
  return runs;
};

export const runSamples = (run: TakeRun): Float32Array => {
  const last = run.chunks.at(-1);
  const samples = new Float32Array(
    last ? last.offset + last.samples.length : 0,
  );
  for (const chunk of run.chunks) {
    samples.set(chunk.samples, chunk.offset);
  }
  return samples;
};

export const fadeQuanta = fadeFrameCount / blockSize;

export const fadedIn = (
  samples: Float32Array<ArrayBuffer>,
): Float32Array<ArrayBuffer> =>
  samples.map((value, frame) =>
    frame < fadeFrameCount ? value * (frame / fadeFrameCount) : value,
  );

export const noise = (length: number): Float32Array<ArrayBuffer> => {
  let seed = 1;
  return Float32Array.from({ length }, () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647 - 0.5) * 0.5;
  });
};

export const sine = (
  frequency: number,
  length: number,
): Float32Array<ArrayBuffer> =>
  Float32Array.from(
    { length },
    (_, index) => 0.5 * Math.sin((2 * Math.PI * frequency * index) / rate),
  );

export const zeroCrossingFrequency = (signal: Float32Array): number => {
  let crossings = 0;
  for (let index = 1; index < signal.length; index += 1) {
    if (signal[index - 1] < 0 !== signal[index] < 0) {
      crossings += 1;
    }
  }
  return (crossings / 2) * (rate / signal.length);
};

export type TakeStream = {
  chunks: LiveTakeChunk[];
  notification: MessagePort;
};

export const createTakeStream = (): TakeStream => {
  const stream = new MessageChannel();
  const chunks: LiveTakeChunk[] = [];
  createRecordingStream({
    port: recordingStreamChannel.outbound(stream.port2),
    onChunk: (chunk) => {
      chunks.push({ ...chunk, samples: chunk.samples.slice() });
    },
  });
  return { chunks, notification: stream.port1 };
};

export type RecordedPiece = {
  songStartFrame: number;
  tempo: number;
  transpose: number;
  octave: number;
  samples: Float32Array<ArrayBuffer>;
};

export const mountTracks = (
  data: ReturnType<typeof playerDataChannel.outbound<MessagePort>>,
  frameCount: number,
  tracks: Record<StemType, Float32Array[]>,
  recording: RecordedPiece[],
): void => {
  const layout = { frameCount, pageStarts: [0] };
  const takes = recording.map((piece, index) => ({
    track: stemTypes.length + index,
    key: `blob:${String(index)}`,
    songStartFrame: piece.songStartFrame,
    tempo: piece.tempo,
    transpose: piece.transpose,
    octave: piece.octave,
    gainDb: 0,
    correctionDb: 0,
    movedFrames: 0,
    take: index,
    frameCount: piece.samples.length,
    pageStarts: [0],
    sounding: true,
  }));
  data.methods.mount({
    projectId: 1,
    frameCount,
    layouts: { lead: layout, backing: layout, instrumental: layout },
    takes,
    residentPageLimit: stemTypes.length + takes.length,
  });
  for (const stem of stemTypes) {
    const channels = tracks[stem];
    const samples = new Float32Array(frameCount * channels.length);
    for (const [index, channel] of channels.entries()) {
      samples.set(channel, index * frameCount);
    }
    data.methods.putPage({
      track: stemTracks[stem],
      index: 0,
      frameCount,
      channelCount: channels.length,
      samples,
    });
  }
  for (const [index, piece] of recording.entries()) {
    data.methods.putPage({
      track: takes[index].track,
      index: 0,
      frameCount: piece.samples.length,
      channelCount: 1,
      samples: piece.samples.slice(),
    });
  }
};

export type Harness = TakeStream & {
  process: (input: Float32Array) => Float32Array;
  player: ReturnType<typeof playerChannel.outbound<MessagePort>>;
  data: ReturnType<typeof playerDataChannel.outbound<MessagePort>>;
};

export const createHarness = async (
  recording: RecordedPiece[],
  playheadPorts: MessagePort[] = [],
  observeOutputBreak?: ObserveOutputBreak,
): Promise<Harness> => {
  const control = new MessageChannel();
  let contextFrame = 0;
  const data = new MessageChannel();
  const runtime = createPlayerRuntime({
    port: playerChannel.inbound(control.port1),
    dataPort: playerDataChannel.inbound(data.port1),
    playheadPorts,
    sampleRate: rate,
    stretch: loadStretch(),
    getCurrentFrame: () => contextFrame,
    observeOutputBreak,
  });
  const take = createTakeStream();
  const frameCount = songSeconds * rate;
  const dataPort = playerDataChannel.outbound(data.port2);
  mountTracks(
    dataPort,
    frameCount,
    {
      lead: [burstTrack(burstSeconds, frameCount)],
      backing: [new Float32Array(frameCount)],
      instrumental: [new Float32Array(frameCount)],
    },
    recording,
  );
  await settle();
  return {
    process: (input) => {
      const outputs = [
        new Float32Array(blockSize),
        new Float32Array(blockSize),
      ];
      runtime.process([[input]], outputs);
      contextFrame += blockSize;
      return outputs[0];
    },
    player: playerChannel.outbound(control.port2),
    data: dataPort,
    ...take,
  };
};
