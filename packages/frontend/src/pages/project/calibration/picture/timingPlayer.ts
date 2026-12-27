import { type CalibrationClick } from '@musetric/engine';
import { openWaveCanvas } from '../../waves/waveBars.js';
import { clickWave } from './clickWave.js';
import {
  canStandAt,
  drawTiming,
  type FlashAt,
  getNumberPlace,
  getRestingStart,
  getTimingSpace,
  numberSize,
  type TimingFlashes,
  type TimingSpace,
  type TimingTexts,
} from './drawTiming.js';
import { clampShare, easeInOut, mix } from './motion.js';
import {
  getTimingPicture,
  mixTimingPictures,
  type TimingClick,
  type TimingPicture,
  type TimingScene,
} from './timingStory.js';

const changeMs = 260;
const followMs = 22;
const catchMs = 60;
const settleMs = 90;
const settleAfterHandMs = 260;
const handRestsMs = 900;
const gatherMs = 450;
export const numberGlideMs = 900;
const greenLeadMs = 100;
const restMs = 1000;
const settledPixels = 0.05;
const settledSeconds = 2e-4;
const longAgoMs = 99_000;
const keptBeats = 2;
const flash = { perBarMs: 12, riseMs: 12, fallMs: 170, light: 0.85 };
const flashMs = 1000;
const clickCount = clickWave[clickWave.length - 1].click + 1;

export const arrivalSeconds = (gatherMs + numberGlideMs) / 1000;

export type TimingView = {
  scene: TimingScene;
  still: boolean;
  delaySeconds: number;
  gapSeconds: number;
  sure: boolean;
  held: boolean;
  texts: Omit<TimingTexts, 'number'>;
  toNumber: (seconds: number) => string;
};

const isMet = (view: TimingView): boolean =>
  view.scene === 'laid' && view.sure && view.gapSeconds === 0;

const getFlash = (passedMs: number, place: number): number => {
  const since = passedMs - place * flash.perBarMs;
  return since < 0
    ? 0
    : Math.min(1, since / flash.riseMs) *
        Math.exp(-since / flash.fallMs) *
        flash.light;
};

export type HeardClicks = {
  clicks: readonly CalibrationClick[];
  heardSeconds: readonly (number | undefined)[];
};

export type ClickBeat = { index: number; atMs: number };

export type TimingPlayer = {
  show: (view: TimingView) => void;
  play: (clickIndex: number) => void;
  hear: (heard: HeardClicks) => void;
  beat: (beat: ClickBeat | undefined) => void;
  redraw: () => void;
  close: () => void;
};

export type NumberFlight = {
  share: number;
  x: number;
  y: number;
  size: number;
};

export type TimingPlayerOptions = {
  canvas: HTMLCanvasElement;
  onFlight: (flight: NumberFlight) => void;
};

type Meeting = { met: boolean; at: number };

export const createTimingPlayer = (
  options: TimingPlayerOptions,
): TimingPlayer => {
  const { canvas, onFlight } = options;
  let view: TimingView | undefined = undefined;
  let clicks: TimingClick[] = [];
  let beats: ClickBeat[] = [];
  let shown: TimingPicture | undefined = undefined;
  let change: { from: TimingPicture; at: number } | undefined = undefined;
  let arrival: { fromSeconds: number; at: number } | undefined = undefined;
  let meeting: Meeting = { met: false, at: -longAgoMs };
  let gapSeconds = 0;
  let start: number | undefined = undefined;
  let startMoves = false;
  let hand = { holds: false, at: -longAgoMs };
  let frame: number | undefined = undefined;
  let drawnAt: number | undefined = undefined;

  const getGap = (current: TimingView, now: number, passed: number) => {
    const target = current.gapSeconds;
    if (arrival) {
      const share = easeInOut((now - arrival.at) / numberGlideMs);
      gapSeconds = mix(arrival.fromSeconds, target, share);
      return share;
    }
    const left = target - gapSeconds;
    gapSeconds =
      current.still || Math.abs(left) < settledSeconds
        ? target
        : target - left * Math.exp(-passed / followMs);
    return 1;
  };

  const getPicture = (current: TimingView, now: number, landed: number) => {
    const { scene, still, delaySeconds, sure } = current;
    const target = getTimingPicture({
      scene,
      now: still ? now + longAgoMs : now,
      delaySeconds,
      gapSeconds,
      sure,
      numberLeft: !sure || landed > 0,
      meeting: { met: meeting.met, seconds: (now - meeting.at) / 1000 },
      clicks,
    });
    const share = change ? easeInOut((now - change.at) / changeMs) : 1;
    if (change && share < 1) {
      return mixTimingPictures(change.from, target, share);
    }
    change = undefined;
    return target;
  };

  const placeStart = (
    current: TimingView,
    space: TimingSpace,
    now: number,
    passed: number,
  ): number => {
    const gap = shown?.gapSeconds ?? 0;
    const rest = getRestingStart(space, gap);
    if (start === undefined) {
      return rest;
    }
    const isStanding =
      hand.holds &&
      (current.held ||
        now - hand.at < handRestsMs ||
        (!meeting.met && canStandAt(space, start, gap)));
    if (isStanding) {
      return start;
    }
    if (current.still) {
      return rest;
    }
    const followed = hand.holds ? settleAfterHandMs : settleMs;
    const next = rest + (start - rest) * Math.exp(-passed / followed);
    return Math.abs(next - rest) < settledPixels ? rest : next;
  };

  const getFlashes = (
    current: TimingView,
    now: number,
  ): TimingFlashes | undefined => {
    if (current.scene === 'run' || current.still || beats.length === 0) {
      return undefined;
    }
    const flashAt =
      (lateSeconds: number): FlashAt =>
      (click, place) =>
        Math.max(
          0,
          ...beats
            .filter((beat) => beat.index % clickCount === click)
            .map((beat) =>
              getFlash(now - beat.atMs - lateSeconds * 1000, place),
            ),
        );
    const { delaySeconds } = current;
    return {
      above: flashAt(delaySeconds),
      below: flashAt(delaySeconds + gapSeconds),
    };
  };

  const isMoving = (current: TimingView, now: number): boolean =>
    current.scene === 'run' ||
    change !== undefined ||
    arrival !== undefined ||
    gapSeconds !== current.gapSeconds ||
    startMoves ||
    (hand.holds && now - hand.at < handRestsMs) ||
    now - meeting.at < restMs ||
    beats.some(
      (beat) =>
        now - beat.atMs <
        (current.delaySeconds + Math.max(0, gapSeconds)) * 1000 + flashMs,
    );

  const draw = (now: number) => {
    const opened = openWaveCanvas(canvas);
    if (!opened || !view) {
      return;
    }
    const passed = drawnAt === undefined ? 0 : Math.max(0, now - drawnAt);
    drawnAt = now;
    const landed = getGap(view, now, passed);
    shown = getPicture(view, now, landed);
    const space = getTimingSpace(opened, shown.fitting);
    const placed = placeStart(view, space, now, passed);
    startMoves = placed !== start;
    start = placed;
    drawTiming(opened, {
      picture: shown,
      start: placed,
      texts: { ...view.texts, number: view.toNumber(shown.toldSeconds) },
      flashes: getFlashes(view, now),
    });
    if (arrival) {
      const { x, y } = getNumberPlace(space, placed, shown.gapSeconds);
      onFlight({
        share: clampShare(landed),
        x: x * space.scale,
        y: y * space.scale,
        size: numberSize * space.scale,
      });
      if (landed >= 1) {
        arrival = undefined;
      }
    }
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

  const land = () => {
    if (arrival) {
      arrival = undefined;
      onFlight({ share: 1, x: 0, y: 0, size: 0 });
    }
  };

  const enter = (next: TimingView, now: number) => {
    const arrives = view?.scene === 'run' && next.scene === 'laid';
    land();
    change = shown && !next.still ? { from: shown, at: now } : undefined;
    hand = { holds: false, at: -longAgoMs };
    if (next.scene === 'run') {
      clicks = [];
    }
    if (arrives && !next.still) {
      arrival = { fromSeconds: next.delaySeconds, at: now + gatherMs };
      meeting = { met: isMet(next), at: now + gatherMs + numberGlideMs };
      return;
    }
    gapSeconds = next.gapSeconds;
    meeting = { met: isMet(next), at: now - longAgoMs };
    if (arrives) {
      onFlight({ share: 1, x: 0, y: 0, size: 0 });
    }
  };

  const turn = (next: TimingView, now: number) => {
    land();
    hand = { holds: true, at: now };
    const met = isMet(next);
    if (met !== meeting.met) {
      meeting = { met, at: met ? now + catchMs + greenLeadMs : now };
    }
  };

  return {
    show: (next) => {
      const now = performance.now();
      if (next.scene !== view?.scene) {
        enter(next, now);
      } else if (next.scene === 'laid') {
        if (next.gapSeconds !== view.gapSeconds) {
          turn(next, now);
        } else if (next.held !== view.held) {
          hand = { ...hand, at: now };
        }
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
    beat: (beat) => {
      beats = beat ? [beat, ...beats].slice(0, keptBeats) : [];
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
