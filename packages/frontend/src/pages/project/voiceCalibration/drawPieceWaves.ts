import { type api } from '@musetric/api';
import { heardBlockSeconds, type HeardRun } from '@musetric/engine';
import { type PieceSpan } from '../piece/pieceModel.js';

const tallestShare = 0.92;
const tallestDb = 6.5;
const dbPerTen = 26;
const quietestDb = -40;
const mostAddedDb = 20;
const leastBarStep = 1.9;
const singerWidth = 0.7;
const voiceWidth = 0.4;
const singerTurn = 0.4;

type Color = readonly [number, number, number];

const singerColor: Color = [141, 141, 141];
const voiceColor: Color = [144, 202, 249];
const matchColor: Color = [102, 187, 106];

const mixColors = (from: Color, to: Color, share: number) => {
  const mixed = from.map((value, index) =>
    Math.round(value + (to[index] - value) * share),
  );
  return `rgb(${mixed.join(' ')})`;
};

export type Levels = readonly (number | undefined)[];

export const getSingerLevels = (
  lead: api.leadLoudness.get.Response,
  offsetDb: number,
): Levels =>
  lead.lufs.map((lufs) => {
    const level = lufs + offsetDb;
    return level > quietestDb ? level : undefined;
  });

export const getVoiceLevels = (
  runs: readonly HeardRun[],
  blockSeconds: number,
  offsetDb: number,
  addedDb = mostAddedDb,
): Levels => {
  const quietestVoiceDb = quietestDb - addedDb;
  const levels: (number | undefined)[] = [];
  for (const run of runs) {
    for (const [block, lufs] of run.lufs.entries()) {
      const seconds =
        run.songSeconds + (block + 0.5) * heardBlockSeconds * run.tempo;
      const index = Math.floor(seconds / blockSeconds);
      const level = lufs + offsetDb;
      if (index >= 0 && level > (levels[index] ?? quietestVoiceDb)) {
        levels[index] = level;
      }
    }
  }
  return levels;
};

const loudest = (levels: Levels, from: number, count: number) => {
  let found: number | undefined = undefined;
  for (let block = Math.max(0, from); block < from + count; block += 1) {
    const level = levels[block];
    if (level !== undefined && (found === undefined || level > found)) {
      found = level;
    }
  }
  return found;
};

export type PieceWavesPicture = {
  width: number;
  height: number;
  view: PieceSpan;
  piece: PieceSpan;
  blockSeconds: number;
  singer: Levels;
  singerShade: number;
  voice: Levels;
  voiceShade: number;
  voiceAddedDb: number;
  matched: number;
  cursor: number | undefined;
};

export const drawPieceWaves = (
  context: CanvasRenderingContext2D,
  picture: PieceWavesPicture,
) => {
  const { width, height, view, piece, blockSeconds, matched, cursor } = picture;
  const middle = height / 2;
  const pixelsPerSecond = width / (view.to - view.from);
  const step = pixelsPerSecond * blockSeconds;
  const joined = Math.max(1, Math.ceil(leastBarStep / step));
  const first = Math.floor(view.from / blockSeconds / joined) * joined;
  const last = Math.ceil(view.to / blockSeconds);

  const drawBars = (
    levels: Levels,
    addedDb: number,
    isShown: (seconds: number) => boolean,
  ) => {
    context.beginPath();
    for (let block = first; block < last; block += joined) {
      const level = loudest(levels, block, joined);
      const seconds = (block + joined / 2) * blockSeconds;
      if (level === undefined || !isShown(seconds)) {
        continue;
      }
      const tall =
        middle *
        tallestShare *
        10 ** ((level + addedDb - tallestDb) / dbPerTen);
      const half = Math.max(1, Math.min(middle - 1, tall));
      const x = (seconds - view.from) * pixelsPerSecond;
      context.moveTo(x, middle - half);
      context.lineTo(x, middle + half);
    }
    context.stroke();
  };
  const isInside = (seconds: number) =>
    seconds >= piece.from && seconds < piece.to;

  context.clearRect(0, 0, width, height);
  context.lineCap = 'round';
  context.lineWidth = step * joined * singerWidth;
  context.strokeStyle = mixColors(singerColor, matchColor, 0);
  context.globalAlpha = picture.singerShade / 2;
  drawBars(picture.singer, 0, (seconds) => !isInside(seconds));
  context.globalAlpha = picture.singerShade;
  context.strokeStyle = mixColors(
    singerColor,
    matchColor,
    matched * singerTurn,
  );
  drawBars(picture.singer, 0, isInside);
  context.globalAlpha = picture.voiceShade;
  context.lineWidth = step * joined * voiceWidth;
  context.strokeStyle = mixColors(voiceColor, matchColor, matched);
  drawBars(picture.voice, picture.voiceAddedDb, isInside);
  context.globalAlpha = 1;

  if (cursor !== undefined && cursor >= view.from && cursor <= view.to) {
    const x = (cursor - view.from) * pixelsPerSecond;
    context.lineCap = 'butt';
    context.lineWidth = 1.5;
    context.strokeStyle = 'rgb(255 255 255)';
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, height);
    context.stroke();
  }
};
