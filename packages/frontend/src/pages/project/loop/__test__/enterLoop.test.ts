import { type api } from '@musetric/api';
import { type EngineRange } from '@musetric/engine';
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { endpoints } from '../../../../api/index.js';
import { visitSong } from '../../visitSong.js';
import { enterLoop } from '../loopActions.js';

const song = vi.hoisted(() => ({
  position: 0,
  state: {},
  setLoop: vi.fn(),
  play: vi.fn(async () => Promise.resolve()),
  wake: vi.fn(async () => Promise.resolve()),
}));
vi.mock('../../../../engine/engine.js', () => ({
  engine: {
    opened: { sampleRate: 1000 },
    position: { read: () => song.position },
    store: { get: () => song.state },
    player: {
      openLoop: song.setLoop,
      setRange: song.setLoop,
      replayRange: song.play,
      wakeOutput: song.wake,
    },
    microphoneAccess: { closeBox: vi.fn() },
    voiceOctave: { open: () => vi.fn() },
  },
}));
vi.mock('../loopView.js', () => ({ loopView: { comeHome: vi.fn() } }));

const standing = {
  frameCount: 40_000,
  duration: 40,
  metronomeDownbeats: [0, 5, 10, 15, 20, 25, 30, 35],
  statuses: { realtime: 'success' },
  transport: { recording: false },
  loopTries: [],
};
const lineRange: EngineRange = { fromFrame: 11_500, toFrame: 14_500 };
const barsRange: EngineRange = { fromFrame: 10_000, toFrame: 30_000 };
const lyrics: api.subtitle.Segment[] = [
  {
    text: 'a',
    start: 12,
    end: 14,
    words: [{ text: 'a', start: 12, end: 14 }],
  },
];

const open = (projectId: number) => {
  const queryClient = new QueryClient();
  const reading = Promise.withResolvers<api.subtitle.Segment[]>();
  const query = {
    ...endpoints.subtitle.get(projectId),
    queryFn: async () => reading.promise,
  };
  const read = queryClient.query(query).catch(() => undefined);
  return {
    leave: visitSong(projectId),
    press: () => {
      enterLoop({ projectId, queryClient });
    },
    settle: async (result: api.subtitle.Segment[] | 'failed') => {
      if (result === 'failed') {
        reading.reject(new Error());
      } else {
        reading.resolve(result);
      }
      await read;
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    },
  };
};

beforeEach(() => {
  song.position = 12_000;
  song.state = standing;
  song.setLoop.mockClear();
  song.play.mockClear();
  song.wake.mockClear();
});

describe('a press on Loop with nothing to wait for', () => {
  it.each([
    ['the lyrics are read', lyrics, lineRange],
    ['the lyrics could not be read', 'failed' as const, barsRange],
  ])(
    'opens and plays inside the press when %s',
    async (_when, result, range) => {
      const { press, settle } = open(1);
      await settle(result);
      press();
      expect(song.setLoop.mock.calls).toEqual([[range]]);
      expect(song.play).toHaveBeenCalledOnce();
      expect(song.wake).not.toHaveBeenCalled();
    },
  );
});

describe('a press on Loop while the lyrics are being read', () => {
  it('wakes the output once, inside the first press, and plays once they came', async () => {
    const { press, settle } = open(1);
    press();
    expect(song.wake).toHaveBeenCalledOnce();
    press();
    expect(song.play).not.toHaveBeenCalled();
    await settle(lyrics);
    expect(song.wake).toHaveBeenCalledOnce();
    expect(song.play).toHaveBeenCalledOnce();
  });

  it('opens the line of the moment of the press', async () => {
    const { press, settle } = open(1);
    press();
    song.position = 30_000;
    expect(song.setLoop).not.toHaveBeenCalled();
    await settle(lyrics);
    expect(song.setLoop.mock.calls).toEqual([[lineRange]]);
  });

  it('opens one loop after more presses, at the last of them', async () => {
    const { press, settle } = open(1);
    song.position = 30_000;
    press();
    press();
    song.position = 12_000;
    press();
    await settle(lyrics);
    expect(song.setLoop.mock.calls).toEqual([[lineRange]]);
  });

  it('opens the bars when the lyrics could not be read', async () => {
    const { press, settle } = open(1);
    press();
    await settle('failed');
    expect(song.setLoop.mock.calls).toEqual([[barsRange]]);
    press();
    await settle('failed');
    expect(song.setLoop.mock.calls).toEqual([[barsRange], [barsRange]]);
  });

  it('opens nothing in a song left before they came', async () => {
    const left = open(1);
    left.press();
    left.leave();
    const next = open(2);
    next.press();
    await left.settle(lyrics);
    expect(song.setLoop).not.toHaveBeenCalled();
    await next.settle([]);
    expect(song.setLoop.mock.calls).toEqual([[barsRange]]);
  });

  it.each([
    ['another loop', { range: barsRange }],
    ['a recording', { transport: { recording: true } }],
  ])('opens nothing over %s', async (_what, started) => {
    const { press, settle } = open(1);
    press();
    song.state = { ...standing, ...started };
    await settle(lyrics);
    expect(song.setLoop).not.toHaveBeenCalled();
  });
});
