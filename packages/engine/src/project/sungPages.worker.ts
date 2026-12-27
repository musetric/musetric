import { pageEndFrame } from '../player/pageLayout.cross.js';
import { type PlayerStemLayout } from '../player/protocol.cross.js';
import { type StemPageReader } from './stemPageReaders.worker.js';
import { type TakeSource } from './takeTracks.worker.js';

const letOthersRun = async () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve);
  });

export type SongStretch = {
  startFrame: number;
  endFrame: number;
};

export const getSungStretch = (
  sources: readonly TakeSource[],
): SongStretch => ({
  startFrame: Math.min(...sources.map((one) => one.songStartFrame)),
  endFrame: Math.max(
    ...sources.map((one) => one.songStartFrame + one.frameCount * one.tempo),
  ),
});

export const takePagesWithin = (
  sources: readonly TakeSource[],
  within: SongStretch,
) => {
  const pages = sources.flatMap((source) => {
    const { songStartFrame, tempo, pageStarts, frameCount } = source;
    return pageStarts.map((from, index) => ({
      source,
      index,
      startFrame: songStartFrame + from * tempo,
      endFrame: songStartFrame + (pageStarts[index + 1] ?? frameCount) * tempo,
    }));
  });
  return pages.filter(
    (page) =>
      page.startFrame < within.endFrame && page.endFrame > within.startFrame,
  );
};

export type Singer = {
  lead: Pick<StemPageReader, 'read'>;
  layout: PlayerStemLayout;
};

export type SungWithSinger = Singer & {
  sources: readonly TakeSource[];
  sampleRate: number;
};

export type HearPage = (
  songFrame: number,
  tempo: number,
  samples: Float32Array,
) => void;

export const hearTakePages = async (
  sung: SungWithSinger,
  within: SongStretch,
  hear: HearPage,
  signal: AbortSignal,
): Promise<void> => {
  for (const page of takePagesWithin(sung.sources, within)) {
    const { samples } = await page.source.read(page.index, signal);
    if (samples) {
      hear(page.startFrame, page.source.tempo, samples);
    }
    await letOthersRun();
    signal.throwIfAborted();
  }
};

export const hearSingerPages = async (
  singer: Singer,
  within: SongStretch,
  hear: HearPage,
  signal: AbortSignal,
): Promise<void> => {
  const { lead, layout } = singer;
  const parts = { samples: false, mean: true };
  for (const [index, startFrame] of layout.pageStarts.entries()) {
    if (
      startFrame < within.endFrame &&
      pageEndFrame(layout, index) > within.startFrame
    ) {
      const { mean } = await lead.read(index, parts, signal);
      hear(startFrame, 1, mean ?? new Float32Array());
      await letOthersRun();
      signal.throwIfAborted();
    }
  }
};
