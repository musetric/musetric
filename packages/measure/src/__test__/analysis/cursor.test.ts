import { describe, expect, it } from 'vitest';
import { type CursorRun } from '../runs.js';
import { analyzeCursor } from './cursor.js';

const sampleRate = 48000;
const screenFrameMs = 1000 / 60;
const heardMs = 100;
const aheadForMs = 50;
const steadyFromMs = 1500;
const playMs = 2500;

const toFrames = (ms: number) => (ms * sampleRate) / 1000;

const times = (toMs: number) =>
  Array.from(
    { length: Math.floor(toMs / screenFrameMs) },
    (_, index) => (index + 0.5) * screenFrameMs,
  );

const createRun = (
  events: CursorRun['events'],
  noted: readonly { time: number; frame: number; playing: boolean }[],
): CursorRun => ({
  sampleRate,
  frameCount: toFrames(60_000),
  frames: noted.map((one) => [one.time, one.frame, one.playing ? 1 : 0]),
  events,
  storeChanges: [],
  buffering: [],
  drawn: [],
  writes: noted.map((one) => [one.time, one.frame]),
  loop: { fromFrame: 0, toFrame: 0 },
  protocol: {
    engine: 'native',
    commands: 0,
    events: 0,
    playheadLines: 0,
    underruns: 0,
  },
});

const placeAt = (time: number) => toFrames(Math.max(0, time - heardMs));

const createPlay = (notedLateMs: (time: number) => number, aheadMs = 0) =>
  createRun(
    [
      [0, 'play', 0],
      [playMs, 'stop', placeAt(playMs)],
    ],
    times(playMs).map((time) => ({
      time: time + notedLateMs(time),
      frame: placeAt(time < heardMs + aheadForMs ? time + aheadMs : time),
      playing: true,
    })),
  );

describe('the lead of the cursor after Play', () => {
  it('is none when only the moments of two frames are noted badly', () => {
    const steady = times(playMs).filter((time) => time > steadyFromMs + 1);
    const { play } = analyzeCursor(
      createPlay((time) => {
        if (time === steady.at(0)) {
          return 10;
        }
        return time === steady.at(-1) ? -8 : 0;
      }),
    );
    expect(play.leadMs).toHaveLength(1);
    expect(play.leadMs[0]).toBeLessThan(0.01);
  });

  it('is told when the cursor starts before the sound', () => {
    const { play } = analyzeCursor(createPlay(() => 0, 20));
    expect(play.leadMs).toHaveLength(1);
    expect(play.leadMs[0]).toBeCloseTo(20, 3);
  });
});

describe('the cursor standing while playing', () => {
  it('counts no wait for the first sound', () => {
    const playAt = 420;
    const seekAgainAt = playAt + 80;
    const { run } = analyzeCursor(
      createRun(
        [
          [0, 'seek', 0],
          [seekAgainAt, 'playSeek', toFrames(5000)],
        ],
        times(seekAgainAt).map((time) => ({
          time,
          frame: 0,
          playing: time > playAt,
        })),
      ),
    );
    expect(run.stalls).toBe(0);
  });

  it('counts a stand in the middle of the song', () => {
    const standFrom = 1000;
    const standMs = 200;
    const { run } = analyzeCursor(
      createRun(
        [
          [0, 'play', 0],
          [playMs, 'stop', placeAt(playMs - standMs)],
        ],
        times(playMs).map((time) => ({
          time,
          frame: placeAt(Math.min(time, Math.max(standFrom, time - standMs))),
          playing: true,
        })),
      ),
    );
    expect(run.stalls).toBe(1);
    expect(run.longestStallMs).toBeGreaterThan(standMs - 2 * screenFrameMs);
  });
});
