import { afterEach, describe, expect, it, vi } from 'vitest';
import { subscribeMediaSession } from '../mediaSession.js';
import { createWebMediaBridge } from '../webMediaBridge.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));
vi.mock('../silentTrack.js', () => ({
  createSilentTrackUrl: () => 'blob:test',
}));

type State = {
  frameCount: number;
  frozen: boolean;
  motion: 'stopped' | 'rolling';
  microphonePreparing: boolean;
  outputStanding: boolean;
  outputRunning: boolean;
  statuses: { realtime: 'success' };
  tempoRatio: number;
  transport: {
    playing: boolean;
    recording: boolean;
    busy: boolean;
    buffering: boolean;
  };
};

const setup = () => {
  let state: State = {
    frameCount: 480000,
    frozen: false,
    motion: 'stopped',
    microphonePreparing: false,
    outputStanding: false,
    outputRunning: true,
    statuses: { realtime: 'success' },
    tempoRatio: 1,
    transport: {
      playing: false,
      recording: false,
      busy: false,
      buffering: false,
    },
  };
  let frame = 0;
  const listeners = new Set<() => void>();
  const updates = new Set<() => void>();
  const seeks = new Set<() => void>();
  const store = {
    get: () => state,
    subscribe: (selector: (value: State) => unknown, listener: () => void) => {
      let previous = selector(state);
      const follow = () => {
        const current = selector(state);
        if (!Object.is(current, previous)) {
          previous = current;
          listener();
        }
      };
      listeners.add(follow);
      return () => listeners.delete(follow);
    },
  };
  const listenTo = (heard: Set<() => void>) => ({
    subscribe: (listener: () => void) => {
      heard.add(listener);
      return () => heard.delete(listener);
    },
  });
  const stop = vi.fn();
  const play = vi.fn();
  holder.engine = {
    opened: { sampleRate: 48000 },
    store,
    player: { readHeardFrame: () => frame, stop, play },
    seeks: listenTo(seeks),
    position: listenTo(updates),
  };
  const move = (next: number) => {
    frame = next;
    for (const listener of updates) listener();
  };
  return {
    stop,
    play,
    change: (next: Partial<State>) => {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
    move,
    seek: (next: number) => {
      move(frame);
      frame = next;
      for (const listener of seeks) listener();
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const transport = { recording: false, buffering: false };
const playing = { ...transport, playing: true, busy: true };
const stopped = { ...transport, playing: false, busy: false };

describe('the media card during an output stand', () => {
  it.each([
    ['a dip of the heard place', 'move', 47_712, [1000, 1010]],
    ['a short seek back', 'seek', 43_200, [1000, 900, 1010]],
    ['the jump of a loop', 'move', 0, [1000, 0, 1010]],
  ] as const)('is told the right places at %s', (_name, step, to, places) => {
    vi.stubGlobal('window', new EventTarget());
    const s = setup();
    const told: number[] = [];
    const clear = subscribeMediaSession(
      {
        update: (state) => {
          told.push(state.positionMs);
        },
        clear: () => undefined,
      },
      'test',
      undefined,
    );
    s.change({ transport: playing });
    s.move(48_000);
    told.length = 0;
    s.change({ outputStanding: true });
    s[step](to);
    s.move(48_480);
    expect(told).toEqual(places);
    clear();
  });

  it('is told an earlier place once the song stopped', () => {
    vi.stubGlobal('window', new EventTarget());
    const s = setup();
    const update = vi.fn();
    const clear = subscribeMediaSession(
      { update, clear: () => undefined },
      'test',
      undefined,
    );
    s.change({ transport: playing });
    s.move(48_000);
    s.change({ outputStanding: true });
    s.change({ transport: stopped });
    s.move(47_712);
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ positionMs: 994 }),
    );
    clear();
  });

  it('holds the card and keeps the silent element playing until output resumes', () => {
    const page = new EventTarget();
    const audioEvents = new EventTarget();
    const audio = {
      paused: true,
      ended: false,
      error: undefined,
      currentTime: 0,
      playbackRate: 1,
      src: '',
      pauseCalls: 0,
      addEventListener: audioEvents.addEventListener.bind(audioEvents),
      play: async () => {
        audio.paused = false;
        audioEvents.dispatchEvent(new Event('play'));
        return Promise.resolve();
      },
      pause: () => {
        audio.pauseCalls += 1;
        audio.paused = true;
        audioEvents.dispatchEvent(new Event('pause'));
      },
      load: () => undefined,
      removeAttribute: () => undefined,
    };
    vi.stubGlobal('window', page);
    vi.stubGlobal('navigator', { userAgent: 'test' });
    vi.stubGlobal('Audio', function audioConstructor() {
      return audio;
    });
    vi.stubGlobal('MediaMetadata', function metadataConstructor() {
      return {};
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const session = {
      playbackState: 'none',
      metadata: undefined,
      setActionHandler: vi.fn(),
      setPositionState: vi.fn(),
    };
    const s = setup();
    let actions = 0;
    page.addEventListener('musetric:media', () => {
      actions += 1;
    });
    const clear = subscribeMediaSession(
      createWebMediaBridge(fake<MediaSession>(session)),
      'test',
      undefined,
    );
    try {
      s.change({
        transport: {
          playing: true,
          recording: false,
          busy: true,
          buffering: false,
        },
      });
      expect(session.playbackState).toBe('playing');
      expect(audio.paused).toBe(false);
      s.move(48000);
      s.change({ outputStanding: true });
      expect(session.playbackState).toBe('paused');
      expect(audio.paused).toBe(false);
      expect(audio.pauseCalls).toBe(0);
      expect(s.stop).not.toHaveBeenCalled();
      expect(actions).toBe(0);
      page.dispatchEvent(
        new CustomEvent('musetric:media', { detail: { action: 'play' } }),
      );
      expect(s.play).toHaveBeenCalledOnce();
      expect(s.stop).not.toHaveBeenCalled();
      page.dispatchEvent(
        new CustomEvent('musetric:media', { detail: { action: 'pause' } }),
      );
      expect(s.stop).toHaveBeenCalledOnce();
      s.stop.mockClear();
      page.dispatchEvent(
        new CustomEvent('musetric:media', { detail: { action: 'play' } }),
      );
      expect(s.play).toHaveBeenCalledTimes(2);
      s.change({ outputStanding: false });
      expect(session.playbackState).toBe('playing');
      expect(audio.paused).toBe(false);
      expect(audio.pauseCalls).toBe(0);
      expect(s.stop).not.toHaveBeenCalled();
      s.change({
        transport: {
          playing: false,
          recording: false,
          busy: false,
          buffering: false,
        },
      });
      expect(session.playbackState).toBe('paused');
      expect(audio.paused).toBe(true);
    } finally {
      clear();
    }
  });
});

describe('the media card while Record waits for the microphone', () => {
  const arming = { ...playing, recording: true };
  const taking = { ...arming, busy: false };
  const standsAt1000 = expect.objectContaining({
    positionMs: 1000,
    playing: true,
    stalled: true,
  });

  const tell = () => {
    const page = new EventTarget();
    vi.stubGlobal('window', page);
    const s = setup();
    const update = vi.fn();
    const clear = subscribeMediaSession(
      { update, clear: () => undefined },
      'test',
      undefined,
    );
    return { ...s, page, update, clear };
  };

  it('stands until the song starts, and is told so at that moment', () => {
    const s = tell();
    s.move(48_000);
    s.change({ transport: arming });
    s.change({ microphonePreparing: true });
    s.change({ microphonePreparing: false });
    for (const [state] of s.update.mock.calls) {
      expect(state).toEqual(standsAt1000);
    }
    expect(s.update).toHaveBeenCalled();
    s.update.mockClear();
    s.change({ motion: 'rolling' });
    expect(s.update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        positionMs: 1000,
        playing: true,
        stalled: false,
      }),
    );
    s.change({ transport: taking });
    s.clear();
  });

  it('stays where the song stands when its pause takes Record back', () => {
    const s = tell();
    s.move(48_000);
    s.change({ transport: arming });
    s.change({ microphonePreparing: true });
    expect(s.update).toHaveBeenLastCalledWith(standsAt1000);
    s.page.dispatchEvent(
      new CustomEvent('musetric:media', { detail: { action: 'pause' } }),
    );
    expect(s.stop).toHaveBeenCalledOnce();
    s.change({ transport: stopped });
    s.change({ microphonePreparing: false });
    expect(s.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        positionMs: 1000,
        playing: false,
        stalled: false,
      }),
    );
    s.clear();
  });

  it('runs on when Record is pressed in a song that plays', () => {
    const s = tell();
    s.change({ transport: playing, motion: 'rolling' });
    s.change({ transport: arming, microphonePreparing: true });
    expect(s.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ playing: true, stalled: false }),
    );
    s.clear();
  });
});
