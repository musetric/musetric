import { type CalibrationClick } from '@musetric/engine';
import { openWaveCanvas } from '../../waves/waveBars.js';
import { drawTiming, type TimingTexts } from './drawTiming.js';
import { easeInOut } from './motion.js';
import {
  getTimingPicture,
  meetingRestsAtSeconds,
  mixTimingPictures,
  type TimingClick,
  type TimingPicture,
  type TimingScene,
} from './timingStory.js';
import { type VoiceLevels } from './voiceLevels.js';

const changeMs = 260;
const followMs = 22;
const settleMs = 90;
const jumpMs = 80;
const settledSeconds = 2e-4;
const longAgoSeconds = 99;

type Follower = {
  read: (target: number, passedMs: number, timeMs: number) => number;
  isSettled: () => boolean;
};

const createFollower = (): Follower => {
  let value: number | undefined = undefined;
  let settled = true;
  return {
    read: (target, passedMs, timeMs) => {
      const from = timeMs === 0 ? target : (value ?? target);
      const next =
        target + (from - target) * Math.exp(-passedMs / Math.max(1, timeMs));
      settled = Math.abs(next - target) < settledSeconds;
      value = settled ? target : next;
      return value;
    },
    isSettled: () => settled,
  };
};

export type TimingView = {
  scene: TimingScene;
  aside: boolean;
  still: boolean;
  delaySeconds: number;
  texts: Omit<TimingTexts, 'number'>;
  toNumber: (seconds: string) => string;
  voices?: VoiceLevels & { laterSeconds: number; listening: boolean };
};

export type HeardClicks = {
  clicks: readonly CalibrationClick[];
  heardSeconds: readonly (number | undefined)[];
};

export type TimingPlayer = {
  show: (view: TimingView) => void;
  play: (clickIndex: number) => void;
  hear: (heard: HeardClicks) => void;
  redraw: () => void;
  close: () => void;
};

export const createTimingPlayer = (
  canvas: HTMLCanvasElement,
  readSongFrame: () => number,
): TimingPlayer => {
  let view: TimingView | undefined = undefined;
  let sceneAt = 0;
  let clicks: TimingClick[] = [];
  let shown: TimingPicture | undefined = undefined;
  let change: { from: TimingPicture; at: number } | undefined = undefined;
  let frame: number | undefined = undefined;
  let drawnAt: number | undefined = undefined;
  let jump = { seconds: 0, at: 0 };
  let middle = 0;
  const gap = createFollower();
  const later = createFollower();
  const place = createFollower();

  const readMiddle = (voices: VoiceLevels, listening: boolean) =>
    listening ? voices.toSeconds(readSongFrame()) : voices.restSeconds;

  const getVoices = (current: TimingView, now: number, passed: number) => {
    const { voices, still } = current;
    if (!voices) {
      return undefined;
    }
    const { singer, you, laterSeconds, listening } = voices;
    const left = still ? 0 : Math.exp((jump.at - now) / jumpMs);
    middle = readMiddle(voices, listening) + jump.seconds * left;
    const laid = later.read(laterSeconds, passed, still ? 0 : followMs);
    const from = middle;
    return {
      singer: (seconds: number) => singer(from + seconds),
      you: (seconds: number) => you(from + seconds - laid),
      pen: listening,
    };
  };

  const getPicture = (current: TimingView, now: number, passed: number) => {
    const { scene, still, delaySeconds } = current;
    const target = getTimingPicture({
      scene,
      now: still ? now + longAgoSeconds * 1000 : now,
      sceneSeconds: still ? longAgoSeconds : (now - sceneAt) / 1000,
      delaySeconds,
      gapSeconds: gap.read(
        delaySeconds,
        passed,
        still || scene !== 'hand' ? 0 : followMs,
      ),
      clicks,
    });
    const share = change ? easeInOut((now - change.at) / changeMs) : 1;
    if (change && share < 1) {
      return mixTimingPictures(change.from, target, share);
    }
    change = undefined;
    return target;
  };

  const isMoving = (current: TimingView, now: number) =>
    current.scene === 'run' ||
    change !== undefined ||
    current.voices?.listening === true ||
    now - jump.at < jumpMs * 8 ||
    !gap.isSettled() ||
    !later.isSettled() ||
    !place.isSettled() ||
    now - sceneAt < meetingRestsAtSeconds * 1000;

  const draw = (now: number) => {
    const opened = openWaveCanvas(canvas);
    if (!opened || !view) {
      return;
    }
    const passed = drawnAt === undefined ? 0 : Math.max(0, now - drawnAt);
    drawnAt = now;
    shown = getPicture(view, now, passed);
    drawTiming(opened, {
      picture: shown,
      placedSeconds: place.read(
        shown.gapSeconds,
        passed,
        view.scene === 'run' && !view.still ? settleMs : 0,
      ),
      aside: view.aside
        ? easeInOut((now - sceneAt) / (view.still ? 1 : 500))
        : 0,
      texts: {
        ...view.texts,
        number: view.toNumber(shown.toldSeconds.toFixed(2)),
      },
      voices: getVoices(view, now, passed),
    });
  };

  const redraw = () => {
    if (frame !== undefined) {
      return;
    }
    const step = () => {
      frame = undefined;
      const now = performance.now();
      draw(now);
      if (view && isMoving(view, now)) {
        redraw();
      } else {
        drawnAt = undefined;
      }
    };
    frame = requestAnimationFrame(step);
  };

  return {
    show: (next) => {
      const now = performance.now();
      if (next.scene !== view?.scene) {
        change = shown && !next.still ? { from: shown, at: now } : undefined;
        sceneAt = now;
        if (next.scene === 'run') {
          clicks = [];
        }
      }
      const listening = next.voices?.listening ?? false;
      if (next.voices && listening !== (view?.voices?.listening ?? false)) {
        jump = {
          seconds: middle - readMiddle(next.voices, listening),
          at: now,
        };
      }
      view = next;
      redraw();
    },
    play: (clickIndex) => {
      if (clickIndex < 0) {
        clicks = [];
      } else {
        clicks[clickIndex] = {
          ...clicks[clickIndex],
          playedAt: performance.now(),
        };
      }
      redraw();
    },
    hear: (heard) => {
      for (const [index, lateSeconds] of heard.heardSeconds.entries()) {
        const click = clicks[index] ?? {};
        if (lateSeconds !== undefined) {
          clicks[index] = {
            ...click,
            heardAt: click.heardAt ?? performance.now(),
            lateSeconds,
            faint: heard.clicks[index] === 'faint',
          };
        }
      }
      redraw();
    },
    redraw,
    close: () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    },
  };
};
