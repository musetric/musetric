import {
  pitchReachSteps,
  type PitchTracker,
  type SpectrogramSource,
  toPitchLine,
} from '@musetric/spectrogram';
import {
  type ControlledPromise,
  createControlledPromise,
  defaultSampleRate,
} from '@musetric/utils';
import { readEpochMs } from '../common/epochTime.cross.js';
import { type HeardPiece } from '../places/phrases.es.js';
import {
  findChangedSteps,
  framesInStep,
  listStepOwners,
  type StepOwners,
  type StepSpan,
} from './changedSteps.worker.js';
import { type SpectrogramTakes } from './protocol.cross.js';
import {
  createRecordingSource,
  type RecordingSource,
  type TakePagesRequest,
} from './recordingSource.worker.js';
import { toTranspose } from './shownTransposes.worker.js';

export const trackedColumns = 512;

const chunkSteps = 256;
const keptChunks = 2;
const semitoneCents = 100;

const splitChunks = (span: StepSpan): StepSpan[] =>
  Array.from(
    { length: Math.ceil((span.to - span.from) / chunkSteps) },
    (_, index) => {
      const from = span.from + index * chunkSteps;
      return { from, to: Math.min(span.to, from + chunkSteps) };
    },
  );

export type RecordingPitchLine = Float32Array<ArrayBuffer>;

type KnownLine = {
  owners: StepOwners;
  line: RecordingPitchLine;
};

export type RecordingPitch = Pick<RecordingSource, 'put' | 'fail'> & {
  setTakes: (takes: SpectrogramTakes) => void;
  read: (songFrameCount: number) => Promise<RecordingPitchLine | undefined>;
  clear: () => void;
};

export type RecordingPitchOptions = {
  createTracker: () => PitchTracker;
  requestPages: (request: TakePagesRequest) => void;
  setPieces: (message: { pieces?: HeardPiece[] }) => void;
};

export const createRecordingPitch = (
  options: RecordingPitchOptions,
): RecordingPitch => {
  const recording = createRecordingSource({ keptSweeps: keptChunks });
  let tracker: PitchTracker | undefined = undefined;
  let known: KnownLine = { owners: [], line: new Float32Array() };
  let arrival: ControlledPromise<void> | undefined = undefined;
  let current: Promise<RecordingPitchLine | undefined> | undefined = undefined;
  let reading = 0;
  let settled = true;

  const getPieces = (): HeardPiece[] =>
    recording.segments().map((segment) => ({
      start: segment.songStartFrame / defaultSampleRate,
      end: segment.songEndFrame / defaultSampleRate,
      takeId: segment.piece.takeId,
      transpose: toTranspose(segment.piece),
    }));
  const wake = () => {
    arrival?.resolve();
    arrival = undefined;
  };
  const stopReading = () => {
    reading += 1;
    current = undefined;
    wake();
  };

  const countMissing = (chunk: StepSpan): number =>
    recording.missingFrames({
      from: (chunk.from - pitchReachSteps.back) * framesInStep,
      to: (chunk.to + pitchReachSteps.ahead) * framesInStep,
    });

  const loadPages = async (
    chunk: StepSpan,
    next: StepSpan | undefined,
    id: number,
  ): Promise<boolean> => {
    recording.sweep();
    while (id === reading) {
      const missing = countMissing(chunk);
      if (next) {
        countMissing(next);
      }
      for (const request of recording.takeWanted()) {
        options.requestPages(request);
      }
      if (missing === 0) {
        return true;
      }
      if (recording.nextRetryAt(performance.now()) !== undefined) {
        return false;
      }
      arrival = createControlledPromise<void>();
      await arrival.promise;
    }
    return false;
  };

  const trackChunk = async (
    source: SpectrogramSource,
    chunk: StepSpan,
  ): Promise<RecordingPitchLine> => {
    tracker ??= options.createTracker();
    const columnsInStep = trackedColumns / chunkSteps;
    const track = await tracker.track(source, {
      firstFrame: chunk.from * columnsInStep,
      frameCount: (chunk.to - chunk.from) * columnsInStep,
    });
    return toPitchLine(track).map((cents, index) =>
      cents === 0
        ? 0
        : cents -
          semitoneCents *
            source.transposeAt((chunk.from + index) * framesInStep),
    );
  };

  const readLine = async (
    songFrameCount: number,
    id: number,
  ): Promise<RecordingPitchLine | undefined> => {
    const source = recording.get(songFrameCount);
    const stepCount = Math.floor(songFrameCount / framesInStep);
    const owners = listStepOwners(recording.segments(), stepCount);
    const line = new Float32Array(stepCount);
    line.set(known.line.subarray(0, stepCount));
    const chunks = findChangedSteps(known.owners, owners).flatMap(splitChunks);
    for (const [index, chunk] of chunks.entries()) {
      const sung = owners
        .slice(chunk.from, chunk.to)
        .some((owner) => owner !== undefined);
      if (!source || !sung) {
        line.fill(0, chunk.from, chunk.to);
        continue;
      }
      if (!(await loadPages(chunk, chunks.at(index + 1), id))) {
        return undefined;
      }
      const cents = await trackChunk(source, chunk);
      if (id !== reading) {
        return undefined;
      }
      line.set(cents, chunk.from);
    }
    known = { owners, line };
    return line;
  };

  const startReading = async (songFrameCount: number) => {
    const id = reading;
    try {
      return await readLine(songFrameCount, id);
    } catch (error) {
      console.error('Failed to track the pitch of the recording', error);
      return undefined;
    } finally {
      if (id === reading) {
        current = undefined;
      }
    }
  };

  return {
    setTakes: (takes) => {
      stopReading();
      settled = takes.live === undefined && takes.voicesPending !== true;
      recording.setTakes(takes);
      recording.prepare(undefined, readEpochMs());
      options.setPieces({ pieces: settled ? getPieces() : undefined });
    },
    put: (...page) => {
      const range = recording.put(...page);
      wake();
      return range;
    },
    fail: (...page) => {
      const failed = recording.fail(...page);
      wake();
      return failed;
    },
    read: async (songFrameCount) => {
      if (!settled || songFrameCount <= 0) {
        return undefined;
      }
      current ??= startReading(songFrameCount);
      const line = await current;
      return line?.slice();
    },
    clear: () => {
      stopReading();
      settled = true;
      recording.clear();
      options.setPieces({});
      known = { owners: [], line: new Float32Array() };
    },
  };
};
