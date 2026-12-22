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
  const emptySubscription = { subscribe: () => () => undefined };
  const stop = vi.fn();
  const play = vi.fn();
  holder.engine = {
    opened: { sampleRate: 48000 },
    store,
    player: { readHeardFrame: () => frame, stop, play },
    seeks: emptySubscription,
    position: {
      subscribe: (listener: () => void) => {
        updates.add(listener);
        return () => updates.delete(listener);
      },
    },
  };
  return {
    stop,
    play,
    change: (next: Partial<State>) => {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
    move: (next: number) => {
      frame = next;
      for (const listener of updates) listener();
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the media card during an output stand', () => {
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
