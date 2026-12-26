import { type api } from '@musetric/api';
import { heardBlockSeconds, type HeardRun } from '@musetric/engine';
import {
  drawWaveBars,
  type WaveBar,
  waveBarStep,
  type WaveCanvas,
  waveColors,
} from '../waves/waveBars.js';

const waveMargin = 5;
const airSeconds = 0.7;
const overSingerDb = 5;
const quietestDb = -90;
const singerOpacity = 0.6;
const asideOpacity = 0.22;
const mutedOpacity = 0.25;
const countOpacity = 0.35;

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

export type Span = {
  from: number;
  to: number;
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
  counting: boolean;
};

type PieceBars = Record<'singer' | 'voice', WaveBar[]>;

const gatherBars = (
  drawn: DrawnPiece,
  view: Span,
  barSeconds: number,
  toBar: (seconds: number, levelDb: number) => WaveBar,
): PieceBars => {
  const { piece, singer, voice } = drawn;
  const bars: PieceBars = { singer: [], voice: [] };
  const firstBar = Math.floor(view.from / barSeconds);
  const lastBar = Math.ceil(view.to / barSeconds);
  for (let bar = firstBar; bar <= lastBar; bar += 1) {
    const seconds = (bar + 0.5) * barSeconds;
    const inside = seconds >= piece.from && seconds < piece.to;
    bars.singer.push({
      ...toBar(seconds, seconds < 0 ? quietestDb : levelAt(singer, seconds)),
      opacity: inside && singer.heard ? singerOpacity : asideOpacity,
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

export type PieceCursor = {
  seconds: number;
  color: string;
};

export const drawPiece = (
  canvas: WaveCanvas,
  drawn: DrawnPiece,
  cursor: PieceCursor | undefined,
): void => {
  const { context, width, height } = canvas;
  const { piece, singer, voice, counting } = drawn;
  const view = { from: piece.from - airSeconds, to: piece.to + airSeconds };
  const perSecond = width / (view.to - view.from);
  const toX = (seconds: number) => (seconds - view.from) * perSecond;
  const topDb = findLoudest(singer, piece) + overSingerDb;
  const bars = gatherBars(
    drawn,
    view,
    waveBarStep / perSecond,
    (seconds, levelDb) => {
      const share = Math.min(1, 10 ** ((levelDb - topDb) / 20));
      const half = (share * (height - 2 * waveMargin)) / 2;
      return {
        x: toX(seconds),
        top: height / 2 - half,
        bottom: height / 2 + half,
      };
    },
  );
  context.globalAlpha = counting ? countOpacity : 1;
  drawWaveBars(context, bars.singer, waveColors.singer);
  if (voice) {
    drawWaveBars(
      context,
      bars.voice,
      voice.matched ? waveColors.fitting : waveColors.voice,
    );
  }
  context.globalAlpha = 1;
  if (cursor) {
    context.fillStyle = cursor.color;
    context.fillRect(
      Math.round(toX(Math.max(view.from, cursor.seconds))) - 1,
      0,
      2,
      height,
    );
  }
};
