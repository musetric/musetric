import { computeChunks, sampleRate, type Span } from './spectralChunker.js';
import { type TranscriptionWord } from './types.js';

export const computePackedChunks = (
  audio: Float32Array,
  chunkSize: number,
  seamSeconds: number,
  minChunk?: number,
): Span[][] => {
  const spans = computeChunks(audio, chunkSize, minChunk);
  const packed: Span[][] = [];
  let current: Span[] = [];
  let currentTotal = 0;
  for (const [start, end] of spans) {
    const duration = end - start;
    let seam = current.length > 0 ? seamSeconds : 0;
    if (current.length > 0 && currentTotal + seam + duration > chunkSize) {
      packed.push(current);
      current = [];
      currentTotal = 0;
      seam = 0;
    }
    current.push([start, end]);
    currentTotal += seam + duration;
  }
  if (current.length > 0) {
    packed.push(current);
  }
  return packed;
};

export type Mapping = [number, number, number];

export type Chunk = {
  start: number;
  end: number;
  segments: Span[];
};

type Piece = {
  from: number;
  to: number;
  pad: boolean;
};

export type Layout = {
  chunks: Chunk[];
  mapping: Mapping[];
  pieces: Piece[];
  totalSamples: number;
};

export const buildLayout = (
  packedChunks: Span[][],
  seamSeconds: number,
): Layout => {
  const chunks: Chunk[] = [];
  const mapping: Mapping[] = [];
  const pieces: Piece[] = [];
  let cursor = 0;
  for (const chunk of packedChunks) {
    const chunkStart = cursor;
    let prevEnd: number | undefined = undefined;
    for (const [start, end] of chunk) {
      const lo = Math.round(start * sampleRate);
      const hi = Math.round(end * sampleRate);
      if (hi <= lo) {
        continue;
      }
      if (prevEnd !== undefined && seamSeconds > 0) {
        const padSamples = Math.round(seamSeconds * sampleRate);
        pieces.push({ from: 0, to: padSamples, pad: true });
        mapping.push([cursor, cursor + seamSeconds, prevEnd]);
        cursor += seamSeconds;
      }
      pieces.push({ from: lo, to: hi, pad: false });
      const duration = (hi - lo) / sampleRate;
      mapping.push([cursor, cursor + duration, lo / sampleRate]);
      cursor += duration;
      prevEnd = end;
    }
    if (cursor > chunkStart) {
      chunks.push({
        start: chunkStart,
        end: cursor,
        segments: [[chunkStart, cursor]],
      });
    }
  }
  let totalSamples = 0;
  for (const piece of pieces) {
    totalSamples += piece.to - piece.from;
  }
  return { chunks, mapping, pieces, totalSamples };
};

export type Compaction = {
  compacted: Float32Array<ArrayBuffer>;
  chunks: Chunk[];
  mapping: Mapping[];
};

export const buildCompaction = (
  audio: Float32Array,
  packedChunks: Span[][],
  seamSeconds: number,
): Compaction => {
  const layout = buildLayout(packedChunks, seamSeconds);
  const compacted = new Float32Array(layout.totalSamples);
  let writeOffset = 0;
  for (const piece of layout.pieces) {
    const length = piece.to - piece.from;
    if (!piece.pad) {
      compacted.set(audio.subarray(piece.from, piece.to), writeOffset);
    }
    writeOffset += length;
  }
  return { compacted, chunks: layout.chunks, mapping: layout.mapping };
};

export const restoreSilences = (
  compacted: Float32Array,
  layout: Layout,
): Float32Array => {
  const last = layout.pieces.reduce((end, piece) => Math.max(end, piece.to), 0);
  const audio = new Float32Array(last);
  let readOffset = 0;
  for (const { from, to, pad } of layout.pieces) {
    const nextOffset = readOffset + to - from;
    if (!pad) {
      audio.set(compacted.subarray(readOffset, nextOffset), from);
    }
    readOffset = nextOffset;
  }
  return audio;
};

export const mapTime = (
  compactedSeconds: number,
  mapping: Mapping[],
  side: 'start' | 'end' = 'start',
): number => {
  if (mapping.length === 0) {
    return compactedSeconds;
  }
  const found = mapping.findIndex((entry) =>
    side === 'start'
      ? compactedSeconds < entry[1]
      : compactedSeconds <= entry[1],
  );
  const index = found < 0 ? mapping.length - 1 : found;
  const [compStart, compEnd, originalStart] = mapping[index];
  const inside = Math.min(Math.max(compactedSeconds, compStart), compEnd);
  const next = index + 1 < mapping.length ? mapping[index + 1][2] : Infinity;
  return Math.min(originalStart + inside - compStart, next);
};

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

export const mapWordsToSong = (
  words: TranscriptionWord[],
  mapping: Mapping[],
): TranscriptionWord[] =>
  words.map((word) => {
    const start = round3(mapTime(word.start, mapping));
    const end = round3(mapTime(word.end, mapping, 'end'));
    return { ...word, start, end: Math.max(start, end) };
  });
