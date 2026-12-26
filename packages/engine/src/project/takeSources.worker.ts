import { type api } from '@musetric/api';
import {
  getRecordingPieceRange,
  getRecordingPieces,
} from '../audioRequest/audioRequest.worker.js';
import { blobTakeKey, heldTakeKey } from '../player/takeKey.cross.js';
import {
  changePiece,
  changeTake,
  type TakeChange,
} from './takeChange.cross.js';
import { readCrossed } from './takeCrossing.worker.js';
import {
  type HeldTake,
  laidStart,
  takePageFrameCount,
} from './takePages.worker.js';
import { type TakeSource } from './takeTracks.worker.js';

const wavHeaderByteLength = 44;
const wavSampleByteLength = 2;
const wavFullScale = 32768;

type StoredPiece = api.audio.recordingPieces.Response['pieces'][number];

export type StoredRecording = {
  recordingId: number | undefined;
  pieces: StoredPiece[];
};

export type RecordingPlace = {
  projectId: number;
  sampleRate: number;
};

export const loadStored = async (
  place: RecordingPlace,
  recordingId: number | undefined,
  signal: AbortSignal,
): Promise<StoredRecording> => {
  if (recordingId === undefined) {
    return { recordingId, pieces: [] };
  }
  const { pieces } = await getRecordingPieces(
    place.projectId,
    recordingId,
    signal,
  );
  const other = pieces.find((piece) => piece.sampleRate !== place.sampleRate);
  if (other) {
    throw new Error(
      `A piece of the recording is at ${String(other.sampleRate)} Hz, the player at ${String(place.sampleRate)} Hz`,
    );
  }
  return { recordingId, pieces };
};

type StoredPlace = RecordingPlace & StoredRecording;

type StoredFrames = {
  from: number;
  to: number;
  signal: AbortSignal;
};

const readStored = async (
  place: StoredPlace,
  piece: StoredPiece,
  frames: StoredFrames,
): Promise<Float32Array<ArrayBuffer> | undefined> => {
  if (place.recordingId === undefined) {
    return undefined;
  }
  const bytes = await getRecordingPieceRange({
    projectId: place.projectId,
    recordingId: place.recordingId,
    blobId: piece.blobId,
    from: wavHeaderByteLength + frames.from * wavSampleByteLength,
    to: wavHeaderByteLength + frames.to * wavSampleByteLength,
    signal: frames.signal,
  });
  const frameCount = frames.to - frames.from;
  if (!bytes || bytes.byteLength < frameCount * wavSampleByteLength) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Float32Array(frameCount);
  for (let index = 0; index < frameCount; index += 1) {
    samples[index] =
      view.getInt16(index * wavSampleByteLength, true) / wavFullScale;
  }
  return samples;
};

const pagedSource = (
  source: Omit<TakeSource, 'pageStarts' | 'read'>,
  sampleRate: number,
  read: (
    from: number,
    to: number,
    signal: AbortSignal,
  ) => Promise<Float32Array<ArrayBuffer>>,
): TakeSource => {
  const step = takePageFrameCount(sampleRate);
  return {
    ...source,
    pageStarts: Array.from(
      { length: Math.ceil(source.frameCount / step) },
      (_, index) => index * step,
    ),
    read: async (index, signal) => {
      const from = index * step;
      const to = Math.min(source.frameCount, from + step);
      const samples = await read(from, to, signal);
      return { index, startFrame: from, frameCount: to - from, samples };
    },
  };
};

const storedSources = (place: StoredPlace): TakeSource[] =>
  place.pieces.map((piece) =>
    pagedSource(
      {
        key: blobTakeKey(piece.blobId),
        takeId: piece.takeId,
        songStartFrame: piece.songStartFrame,
        movedFrames: piece.movedFrames,
        tempo: piece.tempo,
        transpose: piece.transpose,
        octave: piece.octave,
        gainDb: piece.gainDb,
        correctionDb: piece.correctionDb,
        frameCount: piece.frameCount,
      },
      place.sampleRate,
      async (from, to, signal) => {
        const samples = await readStored(place, piece, { from, to, signal });
        if (!samples) {
          throw new Error(`The piece ${piece.blobId} of the recording is gone`);
        }
        return samples;
      },
    ),
  );

type RunRead = (
  runIndex: number,
  from: number,
  to: number,
  signal: AbortSignal,
) => Promise<Float32Array<ArrayBuffer>>;

const runSources = (
  take: HeldTake,
  sampleRate: number,
  read: RunRead,
): TakeSource[] =>
  take.runs.map((run, runIndex) =>
    pagedSource(
      {
        key: heldTakeKey(take.takeId, runIndex),
        takeId: take.takeId,
        songStartFrame: laidStart(run) + take.movedFrames,
        movedFrames: take.movedFrames,
        tempo: take.tempo,
        transpose: take.transpose,
        octave: take.octave,
        gainDb: take.gainDb,
        correctionDb: take.correctionDb,
        frameCount: run.frameCount,
      },
      sampleRate,
      async (from, to, signal) => read(runIndex, from, to, signal),
    ),
  );

const heldSources = (take: HeldTake, place: StoredPlace): TakeSource[] =>
  runSources(take, place.sampleRate, async (runIndex, from, to, signal) =>
    readCrossed(
      take,
      {
        pieces: place.pieces,
        read: async (piece, first, last, reading) =>
          readStored(place, piece, { from: first, to: last, signal: reading }),
      },
      runIndex,
      { from, to, signal },
    ),
  );

export const sungSources = (take: HeldTake, sampleRate: number): TakeSource[] =>
  runSources(take, sampleRate, async (runIndex, from, to) =>
    Promise.resolve(take.read(runIndex, from, to)),
  );

export type FinishedSources = {
  stored: TakeSource[];
  held: TakeSource[];
};

export const finishedSources = (
  place: StoredPlace,
  held: HeldTake | undefined,
  changeOf: (takeId: string) => TakeChange,
): FinishedSources => {
  const pieces = place.pieces.map((piece) =>
    changePiece(piece, changeOf(piece.takeId)),
  );
  const changed = { ...place, pieces };
  const take = held && changeTake(held, changeOf(held.takeId));
  return {
    stored: storedSources(changed),
    held: take ? heldSources(take, changed) : [],
  };
};

type LivePlace = Pick<RecordingPlace, 'sampleRate'> & {
  frameCount: number;
};

export const liveSources = (take: HeldTake, place: LivePlace): TakeSource[] => {
  const last = take.runs.length - 1;
  return sungSources(
    {
      ...take,
      runs: take.runs.map((run, index) =>
        index === last
          ? {
              ...run,
              frameCount: Math.max(
                run.frameCount,
                Math.ceil((place.frameCount - laidStart(run)) / take.tempo),
              ),
            }
          : run,
      ),
    },
    place.sampleRate,
  );
};
