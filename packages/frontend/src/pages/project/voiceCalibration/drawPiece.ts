import { type api } from '@musetric/api';
import { breaksUp, heardBlockSeconds, type HeardRun } from '@musetric/engine';
import {
  drawWaveBars,
  toCssColor,
  type WaveBar,
  waveBarStep,
  type WaveCanvas,
  waveColors,
} from '../waves/waveBars.js';

const trackHeight = 26;
const waveMargin = 6;
const trackMiddle = 17;
const quietestDb = -90;
const singerOpacity = 0.6;
const asideOpacity = 0.22;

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

export type SungLevels = Blocks & {
  broken: readonly number[];
};

export const getSungLevels = (
  runs: readonly HeardRun[],
  gainDb: number,
): SungLevels => {
  const levels: (number | undefined)[] = [];
  const broken = new Set<number>();
  for (const run of runs) {
    for (const [block, lufs] of run.lufs.entries()) {
      const seconds =
        run.songSeconds + (block + 0.5) * heardBlockSeconds * run.tempo;
      const index = Math.floor(seconds / heardBlockSeconds);
      if (index < 0) {
        continue;
      }
      levels[index] = Math.max(lufs, levels[index] ?? quietestDb);
      if (breaksUp(run.topDb[block], gainDb)) {
        broken.add(index);
      }
    }
  }
  return {
    blockSeconds: heardBlockSeconds,
    levels,
    broken: [...broken].toSorted((left, right) => left - right),
  };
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

export type DrawnVoice = SungLevels & {
  addedDb: number;
  matched: boolean;
  showsBroken: boolean;
};

const getVoiceColor = (voice: DrawnVoice) =>
  voice.matched ? waveColors.fitting : waveColors.voice;

export type DrawnPiece = {
  piece: Span;
  singer: Blocks;
  voice?: DrawnVoice;
};

type PieceBars = Record<'singer' | 'voice' | 'broken', WaveBar[]>;

const gatherBars = (
  drawn: DrawnPiece,
  view: Span,
  barSeconds: number,
  toBar: (seconds: number, levelDb: number) => WaveBar,
): PieceBars => {
  const { piece, singer, voice } = drawn;
  const bars: PieceBars = { singer: [], voice: [], broken: [] };
  const addVoice = (voiced: DrawnVoice, seconds: number) => {
    const block = Math.floor(seconds / voiced.blockSeconds);
    if (block >= voiced.levels.length) {
      return;
    }
    if (voiced.showsBroken && voiced.broken.includes(block)) {
      bars.broken.push(toBar(seconds, 0));
    } else {
      bars.voice.push(
        toBar(seconds, levelAt(voiced, seconds) + voiced.addedDb),
      );
    }
  };
  const firstBar = Math.floor(view.from / barSeconds);
  const lastBar = Math.ceil(view.to / barSeconds);
  for (let bar = firstBar; bar <= lastBar; bar += 1) {
    const seconds = (bar + 0.5) * barSeconds;
    const inside = seconds >= piece.from && seconds < piece.to;
    bars.singer.push({
      ...toBar(seconds, seconds < 0 ? quietestDb : levelAt(singer, seconds)),
      opacity: inside ? singerOpacity : asideOpacity,
    });
    if (voice && inside) {
      addVoice(voice, seconds);
    }
  }
  return bars;
};

type WaveView = {
  view: Span;
  line?: number;
};

export const drawPieceWaves = (
  canvas: WaveCanvas,
  drawn: DrawnPiece,
  place: WaveView,
): void => {
  const { context, width } = canvas;
  const { piece, singer, voice } = drawn;
  const { view, line } = place;
  const height = canvas.height - (line === undefined ? 0 : trackHeight);
  const perSecond = width / (view.to - view.from);
  const loudest = findLoudest(singer, piece);
  const toX = (seconds: number) => (seconds - view.from) * perSecond;
  const bars = gatherBars(
    drawn,
    view,
    waveBarStep / perSecond,
    (seconds, levelDb) => {
      const share = Math.min(1, 10 ** ((levelDb - loudest) / 20));
      const half = (share * (height - 2 * waveMargin)) / 2;
      return {
        x: toX(seconds),
        top: height / 2 - half,
        bottom: height / 2 + half,
      };
    },
  );
  drawWaveBars(context, bars.singer, waveColors.singer);
  if (voice) {
    drawWaveBars(context, bars.voice, getVoiceColor(voice));
    drawWaveBars(context, bars.broken, waveColors.broken);
  }

  context.fillStyle = toCssColor(waveColors.voice);
  for (const edge of [piece.from, piece.to]) {
    context.fillRect(Math.round(toX(edge)) - 1, 0, 2, height);
  }
  if (line !== undefined) {
    context.fillStyle = 'white';
    context.fillRect(Math.round(toX(line)) - 1, 0, 2, height);
  }
};

export type PieceTrack = {
  room: Span;
  line: number;
};

export const drawPieceTrack = (
  canvas: WaveCanvas,
  drawn: DrawnPiece,
  track: PieceTrack,
): void => {
  const { context, width, height } = canvas;
  const { piece, voice } = drawn;
  const { room, line } = track;
  const middle = height - trackHeight + trackMiddle;
  const toX = (seconds: number) =>
    ((seconds - room.from) / (room.to - room.from)) * width;
  const drawPart = (from: number, to: number, color: string) => {
    context.fillStyle = color;
    context.fillRect(toX(from), middle - 2, toX(to) - toX(from), 4);
  };

  drawPart(room.from, room.to, 'rgb(255 255 255 / 0.12)');
  drawPart(piece.from, piece.to, 'rgb(255 255 255 / 0.3)');
  if (voice && voice.levels.length > 0) {
    const sungTo = voice.levels.length * voice.blockSeconds;
    drawPart(
      piece.from,
      Math.max(piece.from, Math.min(piece.to, sungTo)),
      toCssColor(getVoiceColor(voice)),
    );
    for (const block of voice.showsBroken ? voice.broken : []) {
      const from = block * voice.blockSeconds;
      drawPart(from, from + voice.blockSeconds, toCssColor(waveColors.broken));
    }
  }
  context.fillStyle = toCssColor(waveColors.voice);
  for (const edge of [piece.from, piece.to]) {
    context.fillRect(Math.round(toX(edge)) - 1, middle - 7, 2, 14);
  }
  context.fillStyle = 'white';
  context.beginPath();
  context.arc(toX(line), middle, 6, 0, 2 * Math.PI);
  context.fill();
};
