import { yieldGpuToCompositor } from '../runtime/gpuCooldown.js';
import {
  buildCompaction,
  buildLayout,
  type Chunk,
  computePackedChunks,
  type Layout,
  type Mapping,
  mapWordsToSong,
  restoreSilences,
} from './audioCompaction.js';
import { dropBunchedWords } from './bunchedWords.js';
import { repairCollapsedWindows } from './collapseRepair.js';
import { repairFlatWindows } from './flatWindows.js';
import {
  dropCreditWords,
  filterHallucinatedSegments,
  filterSignOffSegments,
} from './hallucinationFilter.js';
import { splitSegmentsByLyrics } from './lyricSplitter.js';
import { buildPayloadSegments } from './responseBuilder.js';
import { filterSilentSegments } from './silenceFilter.js';
import { sampleRate, type Span } from './spectralChunker.js';
import {
  type PayloadSegment,
  type TranscriptionSegment,
  type TranscriptionWord,
} from './types.js';
import { joinWordPieces } from './wordPieces.js';
import { leadWordTimes } from './wordTiming.js';

const defaultSegmentGapSeconds = 1.0;

export const groupWordsIntoSegments = (
  words: TranscriptionWord[],
  gap: number,
): TranscriptionSegment[] => {
  const segments: TranscriptionSegment[] = [];
  let current: TranscriptionWord[] = [];
  const flush = (): void => {
    if (current.length === 0) {
      return;
    }
    segments.push({
      start: current[0].start,
      end: current[current.length - 1].end,
      text: current
        .map((word) => word.text.trim())
        .filter(Boolean)
        .join(' '),
      words: current,
    });
    current = [];
  };
  for (const word of words) {
    if (
      current.length > 0 &&
      word.start - current[current.length - 1].end > gap
    ) {
      flush();
    }
    current.push({ ...word, text: word.text.trim() });
  }
  flush();
  return segments;
};

const cleanWords = (words: TranscriptionWord[]): TranscriptionWord[] =>
  dropCreditWords(joinWordPieces(dropBunchedWords(words)));

const shiftWords = (
  words: TranscriptionWord[],
  offset: number,
): TranscriptionWord[] =>
  words.map((word) => ({
    text: word.text,
    start: word.start + offset,
    end: word.end + offset,
  }));

const rms = (audio: Float32Array): number => {
  let sum = 0;
  for (const value of audio) {
    sum += value * value;
  }
  return audio.length > 0 ? Math.sqrt(sum / audio.length) : 0;
};

const languageWindows = 3;

export type DetectLanguage = (audio: Float32Array) => Promise<string>;

const resolveLanguage = async (
  compacted: Float32Array,
  chunks: Chunk[],
  detectLanguage: DetectLanguage,
): Promise<string> => {
  const loudest = chunks
    .map((chunk) =>
      compacted.subarray(
        Math.round(chunk.start * sampleRate),
        Math.round(chunk.end * sampleRate),
      ),
    )
    .map((slice) => ({ slice, level: rms(slice) }))
    .sort((a, b) => b.level - a.level)
    .slice(0, languageWindows);
  const sampleCount = loudest.length;
  const votes = new Map<string, number>();
  let leader = '';
  for (const { slice } of loudest) {
    const language = await detectLanguage(slice);
    votes.set(language, (votes.get(language) ?? 0) + 1);
    if ((votes.get(language) ?? 0) > sampleCount / 2) {
      leader = language;
      break;
    }
  }
  if (leader) {
    return leader;
  }
  let best = 'en';
  let bestVotes = 0;
  for (const [language, count] of votes) {
    if (count > bestVotes) {
      bestVotes = count;
      best = language;
    }
  }
  return best;
};

export type PlanPass = {
  language: string;
  packed: Span[][];
};

type PlanPassOptions = {
  chunkSize: number;
  seamSeconds: number;
  language?: string;
  detectLanguage?: DetectLanguage;
};

export const planPass = async (
  audio: Float32Array,
  options: PlanPassOptions,
): Promise<PlanPass> => {
  const packed = computePackedChunks(
    audio,
    options.chunkSize,
    options.seamSeconds,
  );
  if (packed.length === 0) {
    return { language: '', packed };
  }
  const { compacted, chunks } = buildCompaction(
    audio,
    packed,
    options.seamSeconds,
  );
  const fallback = options.detectLanguage
    ? await resolveLanguage(compacted, chunks, options.detectLanguage)
    : undefined;
  const language = options.language ?? fallback ?? 'en';
  return { language, packed };
};

export type TranscribeBatch = (
  audios: Float32Array[],
  language: string,
) => Promise<TranscriptionWord[][]>;

export const decodeChunksPass = async (
  slices: Float32Array[],
  language: string,
  transcribeBatch: TranscribeBatch,
): Promise<TranscriptionWord[][]> => {
  await yieldGpuToCompositor();
  const decoded = await transcribeBatch(slices, language);
  return decoded.map((words) =>
    words.map((word) => ({
      text: word.text,
      start: word.start,
      end: word.end,
    })),
  );
};

export type TranscribeAligned = (
  audio: Float32Array,
  language: string,
) => Promise<TranscriptionWord[]>;

export type TranscribePrompted = (
  audio: Float32Array,
  language: string,
  prompt: string,
) => Promise<TranscriptionWord[]>;

type RepairPassOptions = {
  compacted: Float32Array;
  packed: Span[][];
  chunks: Chunk[];
  mapping: Mapping[];
  words: TranscriptionWord[][];
  language: string;
  transcribeAligned?: TranscribeAligned;
  transcribeBatch: TranscribeBatch;
  transcribePrompted: TranscribePrompted;
};

export type Replacement = {
  index: number;
  words: TranscriptionWord[];
};

export const repairPass = async (
  options: RepairPassOptions,
): Promise<Replacement[]> => {
  const shifted = options.words.map((words, index) =>
    shiftWords(words, options.chunks[index].start),
  );
  const repaired = await repairCollapsedWindows({
    compacted: options.compacted,
    chunks: options.chunks,
    packed: options.packed,
    wordsPerChunk: shifted,
    mapping: options.mapping,
    transcribeSlice: async (slice) =>
      options.transcribeAligned
        ? await options.transcribeAligned(slice, options.language)
        : ((await options.transcribeBatch([slice], options.language))[0] ?? []),
  });
  const restyled = await repairFlatWindows({
    compacted: options.compacted,
    chunks: options.chunks,
    wordsPerChunk: repaired,
    transcribeSlice: async (slice, prompt) =>
      options.transcribePrompted(slice, options.language, prompt),
  });
  return restyled.flatMap((words, index) =>
    words === shifted[index] ? [] : [{ index, words }],
  );
};

type FinalizePassOptions = {
  compacted: Float32Array;
  packed: Span[][];
  seamSeconds: number;
  words: TranscriptionWord[][];
  replaced: Replacement[];
};

export const finalizePass = (
  options: FinalizePassOptions,
): PayloadSegment[] => {
  const layout: Layout = buildLayout(options.packed, options.seamSeconds);
  const repairs = new Map(
    options.replaced.map((entry) => [entry.index, entry.words]),
  );
  const words = layout.chunks
    .flatMap((chunk, index) =>
      cleanWords(
        repairs.get(index) ?? shiftWords(options.words[index], chunk.start),
      ),
    )
    .sort((a, b) => a.start - b.start);
  const sung = mapWordsToSong(words, layout.mapping);
  const voice = restoreSilences(options.compacted, layout);
  let segments = groupWordsIntoSegments(sung, defaultSegmentGapSeconds);
  segments = splitSegmentsByLyrics(segments);
  segments = filterSilentSegments(segments, voice, sampleRate);
  segments = filterHallucinatedSegments(segments);
  segments = filterSignOffSegments(segments);
  segments = leadWordTimes(segments);
  return buildPayloadSegments(segments);
};
