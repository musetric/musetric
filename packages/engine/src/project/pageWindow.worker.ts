import {
  pageWindowKept,
  pageWindowOrder,
  pageWindowWanted,
  residentStemPages,
  residentTakePages,
} from '@musetric/dsp/stretch';
import {
  type PlayerStemLayout,
  type PlayerWindow,
} from '../player/protocol.cross.js';

export type PagePlacement = {
  take: boolean;
  songStartFrame: number;
  tempo: number;
};

export const stemPlacement: PagePlacement = {
  take: false,
  songStartFrame: 0,
  tempo: 1,
};

export const trackWords = (
  layout: PlayerStemLayout,
  placement: PagePlacement,
): Float64Array =>
  Float64Array.from([
    placement.take ? 1 : 0,
    placement.songStartFrame,
    placement.tempo,
    layout.frameCount,
    ...layout.pageStarts,
  ]);

const windowWords = (window: PlayerWindow) => [
  window.frameIndex,
  window.loop ? 1 : 0,
  window.loop?.fromFrame ?? 0,
  window.loop?.toFrame ?? 0,
];

const pagesOrRefused = (pages: Uint32Array | undefined): number[] => {
  if (!pages) {
    throw new Error('The page window refused its words');
  }
  return Array.from(pages);
};

export type PageAim = {
  wanted: (track: Float64Array) => number[];
  kept: (track: Float64Array) => number[];
  order: (track: Float64Array, pages: number[]) => number[];
};

export type PageWindow = {
  aim: (target: PlayerWindow, played: PlayerWindow) => PageAim;
  stemPages: (layout: PlayerStemLayout) => number;
  takePages: (
    takes: { pageCount: number; tempo: number }[],
    pageFrameCount: number,
  ) => number;
};

export const createPageWindow = (sampleRate: number): PageWindow => ({
  aim: (target, played) => {
    const words = Float64Array.from([
      sampleRate,
      ...windowWords(target),
      ...windowWords(played),
    ]);
    return {
      wanted: (track) => pagesOrRefused(pageWindowWanted(words, track)),
      kept: (track) => pagesOrRefused(pageWindowKept(words, track)),
      order: (track, pages) =>
        pagesOrRefused(pageWindowOrder(words, track, Uint32Array.from(pages))),
    };
  },
  stemPages: (layout) => {
    const pages = residentStemPages(
      sampleRate,
      Float64Array.from([layout.frameCount, ...layout.pageStarts]),
    );
    if (pages === undefined) {
      throw new Error('The page window refused a layout');
    }
    return pages;
  },
  takePages: (takes, pageFrameCount) => {
    const pages = residentTakePages(
      sampleRate,
      pageFrameCount,
      Float64Array.from(takes.flatMap((take) => [take.pageCount, take.tempo])),
    );
    if (pages === undefined) {
      throw new Error('The page window refused the takes');
    }
    return pages;
  },
});
