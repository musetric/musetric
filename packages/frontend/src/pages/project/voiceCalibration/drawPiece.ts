import { type api } from '@musetric/api';
import { heardBlockSeconds, type HeardRun } from '@musetric/engine';
import { runUpSeconds } from '../count/runUp.js';
import {
  drawWaveBars,
  type WaveBar,
  waveBarStep,
  type WaveCanvas,
  waveColors,
} from '../waves/waveBars.js';
import {
  drawCursor,
  drawFigure,
  drawFlash,
  drawStart,
  type MarkColors,
} from './drawMarks.js';
import { crossingSeconds, type ShownPiece } from './pieceMotion.js';
import { type Span } from './pieceView.js';

const waveMargin = 5;
const overSingerDb = 5;
const quietestDb = -90;
const singerOpacity = 0.6;
const asideOpacity = 0.22;
const mutedOpacity = 0.25;
const aheadOpacity = 0.34;

export type Levels = readonly (number | undefined)[];

type Blocks = {
  blockSeconds: number;
  levels: Levels;
};

export const getSingerLevels = (
  lead: api.leadLoudness.get.Response,
  songGainDb: number,
): Blocks => ({
  blockSeconds: lead.blockSeconds,
  levels: lead.lufs.map((lufs) => lufs + songGainDb),
});

export const getSungLevels = (runs: readonly HeardRun[]): Blocks => {
  const levels: (number | undefined)[] = [];
  for (const run of runs) {
    for (const [block, lufs] of run.lufs.entries()) {
      const seconds =
        run.songSeconds + (block + 0.5) * heardBlockSeconds * run.tempo;
      const index = Math.floor(seconds / heardBlockSeconds);
      if (index >= 0) {
        levels[index] = Math.max(lufs, levels[index] ?? quietestDb);
      }
    }
  }
  return { blockSeconds: heardBlockSeconds, levels };
};

const levelAt = (blocks: Blocks, seconds: number): number => {
  const place = seconds / blocks.blockSeconds - 0.5;
  const index = Math.floor(place);
  const before = blocks.levels.at(Math.max(0, index)) ?? quietestDb;
  const after = blocks.levels.at(Math.max(0, index + 1)) ?? quietestDb;
  return before + (after - before) * (place - index);
};

const findLoudest = (blocks: Blocks, piece: Span): number => {
  const { blockSeconds, levels } = blocks;
  const inside = levels.slice(
    Math.floor(piece.from / blockSeconds),
    Math.ceil(piece.to / blockSeconds),
  );
  return Math.max(quietestDb, ...inside.filter((level) => level !== undefined));
};

export type DrawnVoice = Blocks & {
  addedDb: number;
  matched: boolean;
  heard: boolean;
};

export type DrawnPiece = {
  piece: Span;
  singer: Blocks & { heard: boolean };
  voice?: DrawnVoice;
  sung: boolean;
};

const fadeSinger = (drawn: DrawnPiece, past: number) => {
  const { piece, singer, sung } = drawn;
  const crossed = sung ? Math.min(1, Math.max(0, past / crossingSeconds)) : 1;
  const fade = (from: number, to: number) => from + (to - from) * crossed;
  return (seconds: number): number => {
    const after = seconds - piece.from;
    if (sung && after < 0 && after >= -runUpSeconds) {
      return fade(after <= past ? singerOpacity : aheadOpacity, asideOpacity);
    }
    if (after < 0 || seconds >= piece.to || !singer.heard) {
      return asideOpacity;
    }
    return fade(aheadOpacity, singerOpacity);
  };
};

type PieceBars = Record<'singer' | 'voice', WaveBar[]>;

const gatherBars = (
  drawn: DrawnPiece,
  shown: ShownPiece,
  canvas: WaveCanvas,
): PieceBars => {
  const { piece, singer, voice } = drawn;
  const { startX, perSecond } = shown.view;
  const { width, height } = canvas;
  const topDb = findLoudest(singer, piece) + overSingerDb;
  const opacityAt = fadeSinger(drawn, shown.seconds - piece.from);
  const toBar = (seconds: number, levelDb: number): WaveBar => {
    const share = Math.min(1, 10 ** ((levelDb - topDb) / 20));
    const half = (share * (height - 2 * waveMargin)) / 2;
    return {
      x: startX + (seconds - piece.from) * perSecond,
      top: height / 2 - half,
      bottom: height / 2 + half,
    };
  };
  const bars: PieceBars = { singer: [], voice: [] };
  const firstBar = Math.floor(-startX / waveBarStep);
  const lastBar = Math.ceil((width - startX) / waveBarStep);
  for (let bar = firstBar; bar <= lastBar; bar += 1) {
    const seconds = piece.from + ((bar + 0.5) * waveBarStep) / perSecond;
    const inside = seconds >= piece.from && seconds < piece.to;
    bars.singer.push({
      ...toBar(seconds, seconds < 0 ? quietestDb : levelAt(singer, seconds)),
      opacity: opacityAt(seconds),
    });
    if (voice && inside && seconds < voice.levels.length * voice.blockSeconds) {
      bars.voice.push({
        ...toBar(seconds, levelAt(voice, seconds) + voice.addedDb),
        opacity: voice.heard ? 1 : mutedOpacity,
      });
    }
  }
  return bars;
};

export type PieceColors = MarkColors & {
  cursor?: string;
  still: boolean;
};

export const drawPiece = (
  canvas: WaveCanvas,
  drawn: DrawnPiece,
  shown: ShownPiece,
  colors: PieceColors,
): void => {
  const { context, width } = canvas;
  const { piece, voice, sung } = drawn;
  const { view, seconds } = shown;
  const past = seconds - piece.from;
  const bars = gatherBars(drawn, shown, canvas);
  drawWaveBars(context, bars.singer, waveColors.singer);
  if (voice) {
    drawWaveBars(
      context,
      bars.voice,
      voice.matched ? waveColors.fitting : waveColors.voice,
    );
  }
  drawFigure(canvas, shown, past, colors);
  drawStart(canvas, shown, colors);
  const x = Math.round(view.startX + past * view.perSecond);
  const cursorX = Math.min(width - 1, Math.max(1, x));
  if (sung && !colors.still) {
    drawFlash(canvas, cursorX, past, colors.start);
  }
  if (sung) {
    drawCursor(canvas, cursorX, past < 0 ? colors.figure : colors.start);
  } else if (colors.cursor) {
    drawCursor(canvas, cursorX, colors.cursor);
  }
};
