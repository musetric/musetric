import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type MediaAction } from '../mediaBridge.js';
import { createWebMediaBridge } from '../webMediaBridge.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

vi.mock('../silentTrack.js', () => ({
  createSilentTrackUrl: () => 'data:test',
}));

const state = {
  title: 'test',
  durationMs: 10_000,
  positionMs: 0,
  playing: true,
  recording: false,
  speed: 1,
};

const settle = async () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

const setup = () => {
  const page = new EventTarget();
  const events = new EventTarget();
  const starts: PromiseWithResolvers<void>[] = [];
  const silence = {
    paused: true,
    ended: false,
    currentTime: 0,
    addEventListener: events.addEventListener.bind(events),
    play: vi.fn(async () => {
      const start = Promise.withResolvers<void>();
      starts.push(start);
      return start.promise;
    }),
    pause: vi.fn(() => {
      silence.paused = true;
    }),
    load: vi.fn(),
    removeAttribute: vi.fn(),
  };
  vi.stubGlobal('window', page);
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('Audio', function audioConstructor() {
    return silence;
  });
  vi.stubGlobal('MediaMetadata', function metadataConstructor() {
    return {};
  });
  const bridge = createWebMediaBridge(
    fake<MediaSession>({
      setActionHandler: vi.fn(),
      setPositionState: vi.fn(),
    }),
  );
  const actions: string[] = [];
  page.addEventListener('musetric:media', (event) => {
    const { action } = fake<CustomEvent<MediaAction>>(event).detail;
    actions.push(action);
    if (action === 'refresh') {
      bridge.update(state);
    }
  });
  return {
    actions,
    bridge,
    silence,
    press: (kind: 'click' | 'keydown') => page.dispatchEvent(new Event(kind)),
    pauseEvent: () => {
      silence.paused = true;
      events.dispatchEvent(new Event('pause'));
    },
    grant: async () => {
      silence.paused = false;
      starts.at(-1)?.resolve();
      await settle();
    },
    refuse: (name: string) => {
      starts.at(-1)?.reject(new DOMException('', name));
    },
  };
};

describe('the silent track of the media card', () => {
  let s = setup();
  beforeEach(() => {
    s = setup();
    s.bridge.update(state);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['the refusal', 'the pause'])(
    'does not stop the song when its start is refused, %s first',
    async (first) => {
      if (first === 'the refusal') {
        s.refuse('NotAllowedError');
        s.pauseEvent();
      } else {
        s.pauseEvent();
        s.refuse('NotAllowedError');
      }
      await settle();
      expect(s.actions).toEqual([]);
    },
  );

  it('stops the song when it is paused a moment after its start', async () => {
    await s.grant();
    s.pauseEvent();
    await settle();
    expect(s.actions).toEqual(['pause']);
  });

  it('stops the song when it is paused before its start is told', async () => {
    s.pauseEvent();
    s.refuse('AbortError');
    await settle();
    expect(s.actions).toEqual(['pause']);
  });

  it('starts again at the next press after a refusal, and only then', async () => {
    s.refuse('NotAllowedError');
    await settle();
    expect(s.silence.play).toHaveBeenCalledTimes(1);
    s.press('keydown');
    expect(s.silence.play).toHaveBeenCalledTimes(2);
    s.refuse('NotAllowedError');
    await settle();
    s.press('click');
    expect(s.silence.play).toHaveBeenCalledTimes(3);
    await s.grant();
    s.press('click');
    expect(s.silence.play).toHaveBeenCalledTimes(3);
    s.pauseEvent();
    await settle();
    expect(s.actions).toEqual(['refresh', 'refresh', 'pause']);
  });

  it('waits for no press once the song stopped', async () => {
    s.refuse('NotAllowedError');
    await settle();
    s.bridge.update({ ...state, playing: false });
    s.press('click');
    expect(s.actions).toEqual([]);
  });

  it('waits for no press when the song stopped before the refusal', async () => {
    s.bridge.update({ ...state, playing: false });
    s.refuse('NotAllowedError');
    await settle();
    s.press('click');
    expect(s.actions).toEqual([]);
  });
});
