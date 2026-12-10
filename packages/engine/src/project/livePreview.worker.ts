import { type InitOutput } from '@musetric/dsp/capture';
import { createSampleRing } from '../audioSession/sampleRing.cross.js';
import { type Playhead } from '../player/playhead.cross.js';
import { type CapturedPreview } from './protocol.cross.js';

const kernelReach = 32;

type ContextPreview = {
  capturedAt: number;
  samples: Float32Array<ArrayBuffer>;
};

type PreviewRun = {
  sampleRate: number;
  startAt: number;
  written: number;
  next: number;
};

export type ConvertPreview = (
  chunk: CapturedPreview,
) => ContextPreview | undefined;

export const createPreviewConverter = (
  capture: InitOutput,
  contextSampleRate: number,
): ConvertPreview => {
  const ring = createSampleRing(capture);
  let run: PreviewRun | undefined = undefined;

  const continues = (current: PreviewRun, chunk: CapturedPreview) =>
    current.sampleRate === chunk.sampleRate &&
    Math.abs(
      chunk.capturedAt -
        current.startAt -
        (current.written / current.sampleRate) * 1000,
    ) <=
      (chunk.samples.length / chunk.sampleRate) * 500;

  return (chunk) => {
    const { capturedAt, sampleRate, samples } = chunk;
    if (sampleRate === contextSampleRate) {
      run = undefined;
      return { capturedAt, samples };
    }
    const step = sampleRate / contextSampleRate;
    if (!run || !continues(run, chunk)) {
      ring.clear();
      ring.setStep(step);
      run = { sampleRate, startAt: capturedAt, written: 0, next: 0 };
    }
    ring.write(run.written, samples);
    run.written += samples.length;
    const count = Math.ceil((run.written - kernelReach) / step) - run.next;
    if (count <= 0) {
      return undefined;
    }
    const at = run.next * step;
    const output = new Float32Array(count);
    ring.render(output, at, step);
    run.next += count;
    return {
      capturedAt: run.startAt + (at / sampleRate) * 1000,
      samples: output,
    };
  };
};

export type LivePreviewTake = {
  key: string;
  songStartFrame: number;
  tempo: number;
  frameCount: number;
};

type PreviewTail = {
  take: LivePreviewTake;
  written: number;
  previewEnd: number;
  revision: number | undefined;
  joinAt: number | undefined;
};

export type LivePreview = {
  show: (take: LivePreviewTake | undefined) => void;
  place: (offset: number, samples: Float32Array<ArrayBuffer>) => void;
  capture: (chunk: CapturedPreview) => void;
  clear: () => void;
};

export type CreateLivePreviewOptions = {
  convert: ConvertPreview;
  playhead: Pick<Playhead, 'read' | 'readFrameIndexAt'>;
  write: (offset: number, samples: Float32Array<ArrayBuffer>) => void;
};

export const createLivePreview = (
  options: CreateLivePreviewOptions,
): LivePreview => {
  const { convert, playhead, write } = options;
  let tail: PreviewTail | undefined = undefined;

  return {
    show: (take) => {
      if (!take) {
        tail = undefined;
        return;
      }
      if (tail?.take.key === take.key) {
        tail.take = take;
        return;
      }
      tail = {
        take,
        written: 0,
        previewEnd: 0,
        revision: undefined,
        joinAt: undefined,
      };
    },
    place: (offset, samples) => {
      write(offset, samples);
      if (tail) {
        tail.written = Math.max(tail.written, offset + samples.length);
      }
    },
    capture: (chunk) => {
      const preview = tail && convert(chunk);
      if (!tail || !preview) {
        return;
      }
      const { take } = tail;
      const { rate, revision } = playhead.read();
      const { samples } = preview;
      const songFrame = playhead.readFrameIndexAt(preview.capturedAt);
      const placed = Math.round((songFrame - take.songStartFrame) / take.tempo);
      if (rate === 0) {
        tail.joinAt ??= placed;
        return;
      }
      if (tail.revision !== revision && tail.previewEnd > 0) {
        tail.joinAt ??= tail.previewEnd;
      }
      tail.revision = revision;
      if (tail.joinAt !== undefined && tail.written < tail.joinAt) {
        return;
      }
      tail.joinAt = undefined;
      const start =
        Math.abs(placed - tail.previewEnd) <= samples.length / 2
          ? tail.previewEnd
          : placed;
      const offset = Math.max(start, tail.written);
      const end = Math.min(take.frameCount, start + samples.length);
      if (offset >= end) {
        return;
      }
      write(offset, samples.slice(offset - start, end - start));
      tail.previewEnd = start + samples.length;
    },
    clear: () => {
      tail = undefined;
    },
  };
};
