import { type SpectrogramTakes } from '../spectrogram/protocol.cross.js';
import { type TakeVoices } from '../takeLoudness/takeVoices.worker.js';
import { type LivePreviewTake } from './livePreview.worker.js';
import { crossedEdges } from './takeCrossing.worker.js';
import { type HeldTake } from './takePages.worker.js';
import { type TakeSource } from './takeTracks.worker.js';

export type SpectrogramSources = {
  laid: TakeSource[];
  live?: HeldTake;
  liveRuns: TakeSource[];
  voices: Pick<TakeVoices, 'voiceDbOf' | 'arePending'>;
};

export type ListedTakes = {
  shown: SpectrogramTakes;
  preview?: LivePreviewTake;
};

export const listSpectrogramTakes = (
  sources: SpectrogramSources,
): ListedTakes => {
  const { laid, live, liveRuns, voices } = sources;
  const takes = [...laid, ...liveRuns].map((source, index) => {
    const run = index - laid.length;
    const edges = live && run >= 0 ? crossedEdges(live, run) : undefined;
    return {
      key: source.key,
      takeId: source.takeId,
      songStartFrame: source.songStartFrame,
      tempo: source.tempo,
      transpose: source.transpose,
      octave: source.octave,
      gainDb: source.gainDb,
      voiceDb: voices.voiceDbOf(source),
      frameCount: source.frameCount,
      pageStarts: source.pageStarts,
      crossing: edges && {
        rose: edges.rose,
        falls: edges.falls && run < liveRuns.length - 1,
      },
    };
  });
  const liveKey = liveRuns.at(-1)?.key;
  const liveTake = takes.find((take) => take.key === liveKey);
  const liveRun = live?.runs.at(-1);
  return {
    shown: { takes, live: liveKey, voicesPending: voices.arePending() },
    preview: liveTake &&
      liveRun && {
        key: liveTake.key,
        startFrame: liveRun.startFrame,
        tempo: liveTake.tempo,
        frameCount: liveTake.frameCount,
      },
  };
};
