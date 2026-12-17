import { type InitOutput } from '@musetric/dsp/capture';
import { createSampleRing } from '../audioSession/sampleRing.cross.js';
import { type Playhead } from '../player/playhead.cross.js';
import { crossFrames, fade } from '../player/recordingPieces.cross.js';
import {
  alignFrames,
  lagOf,
  mostLagFrames,
} from './previewAlignment.worker.js';
import { type CapturedPreview } from './protocol.cross.js';

const kernelReach = 32;
const keptMs = 2_000;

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

type Drawn = {
  offset: number;
  samples: Float32Array<ArrayBuffer>;
};

const endOf = (drawn: Drawn) => drawn.offset + drawn.samples.length;

const joined = (first: Drawn, second: Drawn): Drawn => {
  const samples = new Float32Array(
    second.offset + second.samples.length - first.offset,
  );
  samples.set(first.samples);
  samples.set(second.samples, second.offset - first.offset);
  return { offset: first.offset, samples };
};

const rise = (samples: Float32Array) => {
  const reach = Math.min(crossFrames, samples.length);
  for (let index = 0; index < reach; index += 1) {
    samples[index] *= 1 - fade(index, reach);
  }
};

const drawnUnder = (ahead: readonly Drawn[], start: number, end: number) => {
  const under = new Float32Array(end - start).fill(Number.NaN);
  for (const drawn of ahead) {
    const from = Math.max(start, drawn.offset);
    const to = Math.min(end, endOf(drawn));
    if (from < to) {
      under.set(
        drawn.samples.subarray(from - drawn.offset, to - drawn.offset),
        from - start,
      );
    }
  }
  return under;
};

const crossInto = (laid: Drawn, ahead: readonly Drawn[]): boolean => {
  const end = endOf(laid);
  if (!ahead.some((drawn) => endOf(drawn) > end)) {
    return false;
  }
  const reach = Math.min(crossFrames, laid.samples.length);
  const base = laid.samples.length - reach;
  const under = drawnUnder(ahead, end - reach, end);
  for (let index = 0; index < reach; index += 1) {
    const kept = fade(index, reach);
    const drawn = Number.isNaN(under[index]) ? 0 : under[index];
    laid.samples[base + index] =
      laid.samples[base + index] * kept + drawn * (1 - kept);
  }
  return true;
};

const keepOwn = (own: Drawn | undefined, laid: Drawn): Drawn => {
  const kept =
    own && own.offset <= laid.offset && laid.offset <= endOf(own)
      ? joined(own, laid)
      : laid;
  const from = Math.max(0, kept.samples.length - alignFrames);
  return { offset: kept.offset + from, samples: kept.samples.slice(from) };
};

type Heard = {
  capturedAt: number;
  songFrame: number;
  rate: number;
  revision: number;
  samples: Float32Array<ArrayBuffer>;
};

export type LivePreviewTake = {
  key: string;
  startFrame: number;
  tempo: number;
  frameCount: number;
};

type PreviewTail = {
  take: LivePreviewTake;
  caughtUp: boolean;
  written: number;
  previewEnd: number;
  revision: number | undefined;
  joinAt: number | undefined;
  ahead: Drawn[];
  crossed: Drawn | undefined;
  own: Drawn | undefined;
  shift: number;
  searchedAt: number | undefined;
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
  let heard: Heard[] = [];

  const draw = (current: PreviewTail, drawn: Drawn) => {
    current.ahead.push({
      offset: drawn.offset,
      samples: drawn.samples.slice(),
    });
    write(drawn.offset, drawn.samples);
  };

  const lay = (current: PreviewTail, chunk: Heard): Drawn | undefined => {
    const { take } = current;
    const { samples } = chunk;
    const placed =
      Math.round((chunk.songFrame - take.startFrame) / take.tempo) +
      current.shift;
    if (chunk.rate === 0) {
      current.joinAt ??= placed;
      return undefined;
    }
    if (current.revision !== chunk.revision && current.previewEnd > 0) {
      current.joinAt ??= current.previewEnd;
    }
    current.revision = chunk.revision;
    if (current.joinAt !== undefined && current.written < current.joinAt) {
      return undefined;
    }
    current.joinAt = undefined;
    const start =
      Math.abs(placed - current.previewEnd) <= samples.length / 2
        ? current.previewEnd
        : placed;
    const offset = Math.max(start, current.written);
    const end = Math.min(take.frameCount, start + samples.length);
    if (offset >= end) {
      return undefined;
    }
    const drawn = samples.slice(offset - start, end - start);
    if (offset > Math.max(current.written, current.previewEnd)) {
      rise(drawn);
    }
    current.previewEnd = start + samples.length;
    return { offset, samples: drawn };
  };

  const catchUp = (current: PreviewTail) => {
    current.caughtUp = true;
    const { revision } = playhead.read();
    const pieces: Drawn[] = [];
    for (const chunk of heard) {
      const drawn =
        chunk.rate !== 0 && chunk.revision === revision
          ? lay(current, chunk)
          : undefined;
      const last = pieces.at(-1);
      if (drawn && last && endOf(last) === drawn.offset) {
        pieces[pieces.length - 1] = joined(last, drawn);
      } else if (drawn) {
        pieces.push(drawn);
      }
    }
    for (const piece of pieces) {
      draw(current, piece);
    }
  };

  const move = (current: PreviewTail, lag: number) => {
    current.shift -= lag;
    current.previewEnd -= lag;
    const left = Math.max(current.written, current.previewEnd);
    if (lag > 0 && left < current.previewEnd + lag) {
      write(left, new Float32Array(current.previewEnd + lag - left));
    }
    for (const drawn of current.ahead) {
      drawn.offset -= lag;
      const from = Math.max(current.written, drawn.offset);
      if (from < endOf(drawn)) {
        write(from, drawn.samples.slice(from - drawn.offset));
      }
    }
  };

  const align = (current: PreviewTail) => {
    const { own } = current;
    if (!own) {
      return;
    }
    const under = drawnUnder(
      current.ahead,
      own.offset - mostLagFrames,
      endOf(own) + mostLagFrames,
    );
    const lag = lagOf(own.samples, under, endOf(own), current);
    if (lag !== 0) {
      move(current, lag);
    }
  };

  const keep = (chunk: Heard) => {
    heard.push(chunk);
    const oldest = chunk.capturedAt - keptMs;
    const kept = heard.findIndex((earlier) => earlier.capturedAt >= oldest);
    if (kept > 0) {
      heard = heard.slice(kept);
    }
  };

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
        caughtUp: false,
        written: 0,
        previewEnd: 0,
        revision: undefined,
        joinAt: undefined,
        ahead: [],
        crossed: undefined,
        own: undefined,
        shift: 0,
        searchedAt: undefined,
      };
    },
    place: (offset, samples) => {
      const current = tail;
      if (!current) {
        write(offset, samples);
        return;
      }
      if (!current.caughtUp) {
        catchUp(current);
      }
      const end = offset + samples.length;
      if (end < current.written) {
        write(offset, samples);
        return;
      }
      const { crossed } = current;
      current.crossed = undefined;
      let laid: Drawn = { offset, samples };
      if (crossed && endOf(crossed) === offset) {
        laid = joined(crossed, laid);
      } else if (crossed) {
        write(crossed.offset, crossed.samples);
      }
      current.written = end;
      current.ahead = current.ahead.filter(
        (drawn) => endOf(drawn) > end - alignFrames - mostLagFrames,
      );
      current.own = keepOwn(current.own, laid);
      align(current);
      const under = laid.samples.slice(
        Math.max(0, laid.samples.length - crossFrames),
      );
      if (crossInto(laid, current.ahead)) {
        current.crossed = { offset: end - under.length, samples: under };
      }
      write(laid.offset, laid.samples);
    },
    capture: (chunk) => {
      const preview = convert(chunk);
      if (!preview) {
        return;
      }
      const { rate, revision } = playhead.read();
      const captured: Heard = {
        capturedAt: preview.capturedAt,
        songFrame: playhead.readFrameIndexAt(preview.capturedAt),
        rate,
        revision,
        samples: preview.samples,
      };
      keep(captured);
      if (!tail) {
        return;
      }
      if (!tail.caughtUp) {
        catchUp(tail);
        return;
      }
      const drawn = lay(tail, captured);
      if (drawn) {
        draw(tail, drawn);
      }
    },
    clear: () => {
      tail = undefined;
      heard = [];
    },
  };
};
