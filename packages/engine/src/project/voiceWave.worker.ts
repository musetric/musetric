import {
  pieceGain,
  type RecordingSegment,
  toRecordingSegments,
} from '../player/recordingPieces.cross.js';
import { takePagesWithin } from './sungPages.worker.js';
import { type TakeSource } from './takeTracks.worker.js';
import { type TrackPage } from './trackReads.worker.js';
import { hearVoiceSteps, toVoiceStep } from './voiceSteps.worker.js';
import { voiceStepFrames } from './voiceWave.cross.js';

const describeSource = (source: TakeSource): string =>
  [source.key, source.songStartFrame, source.tempo].join(' ');

type HeardSource = {
  loudness: Float32Array;
  pages: Set<number>;
};

const openSource = (source: TakeSource): HeardSource => {
  const stepCount =
    toVoiceStep(source, source.frameCount) + 1 - toVoiceStep(source, 0);
  return { loudness: new Float32Array(stepCount), pages: new Set() };
};

export type VoiceRecording = {
  sources: readonly TakeSource[];
  frameCount: number;
  signal: AbortSignal;
};

export type VoiceWaveReads = {
  hear: (source: TakeSource) => TakeSource;
  setRecording: (recording: VoiceRecording | undefined) => void;
  follow: (message: { followed: boolean }) => void;
};

export const createVoiceWaveReads = (
  tell: (message: { peaks: Float32Array<ArrayBuffer> }) => void,
): VoiceWaveReads => {
  const heard = new Map<string, HeardSource>();
  let recording: VoiceRecording | undefined = undefined;
  let followed = false;
  let reading = 0;

  const measure = (source: TakeSource, page: TrackPage) => {
    const { index, startFrame, samples } = page;
    const known = heard.get(describeSource(source)) ?? openSource(source);
    const { loudness, pages } = known;
    if (!samples || pages.has(index)) {
      return;
    }
    const startStep = toVoiceStep(source, 0);
    hearVoiceSteps(source, startFrame, samples, (step, low, high) => {
      const at = step - startStep;
      loudness[at] = Math.max(loudness[at], -low, high);
    });
    pages.add(index);
    heard.set(describeSource(source), known);
  };

  const listUnheard = (segment: RecordingSegment<TakeSource>) => {
    const { piece, songStartFrame, songEndFrame } = segment;
    const within = { startFrame: songStartFrame, endFrame: songEndFrame };
    const known = heard.get(describeSource(piece));
    return takePagesWithin([piece], within).filter(
      (page) => !known?.pages.has(page.index),
    );
  };

  const layRecording = (
    segments: readonly RecordingSegment<TakeSource>[],
    frameCount: number,
  ) => {
    const peaks = new Float32Array(Math.ceil(frameCount / voiceStepFrames));
    const toStep = (frame: number) =>
      Math.min(peaks.length, Math.max(0, Math.round(frame / voiceStepFrames)));
    for (const { piece, songStartFrame, songEndFrame } of segments) {
      const { loudness } =
        heard.get(describeSource(piece)) ?? openSource(piece);
      const startStep = toVoiceStep(piece, 0);
      const endStep = toStep(songEndFrame);
      const gain = pieceGain(piece);
      for (let step = toStep(songStartFrame); step < endStep; step += 1) {
        peaks[step] = loudness[step - startStep] * gain;
      }
    }
    return peaks;
  };

  const readRecording = async () => {
    reading += 1;
    const id = reading;
    const current = recording;
    if (!current || !followed) {
      return;
    }
    const { frameCount, signal } = current;
    const segments = toRecordingSegments(current.sources);
    try {
      for (const page of segments.flatMap(listUnheard)) {
        await page.source.read(page.index, signal);
        if (id !== reading) {
          return;
        }
      }
      tell({ peaks: layRecording(segments, frameCount) });
    } catch (error) {
      if (!signal.aborted) {
        console.error('Failed to read the wave of the recording', error);
      }
    }
  };

  const hear = (source: TakeSource): TakeSource => ({
    ...source,
    read: async (index, signal) => {
      const page = await source.read(index, signal);
      measure(source, page);
      return page;
    },
  });

  return {
    hear,
    setRecording: (next) => {
      recording = next && { ...next, sources: next.sources.map(hear) };
      const kept = new Set(next?.sources.map(describeSource));
      for (const name of heard.keys()) {
        if (!kept.has(name)) {
          heard.delete(name);
        }
      }
      void readRecording();
    },
    follow: (message) => {
      ({ followed } = message);
      void readRecording();
    },
  };
};
