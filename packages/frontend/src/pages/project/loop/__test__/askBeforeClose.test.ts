import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';
import { type LoopLeaving, useProjectStore } from '../../store.js';
import { askBeforeClose } from '../askBeforeClose.js';

type Holder = {
  tries: object[];
  songAside?: { loopTries: object[] };
  close: Mock;
  leaveLoop: Mock;
};
const holder = vi.hoisted<Holder>(() => ({
  tries: [],
  close: vi.fn(),
  leaveLoop: vi.fn(),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ close: holder.close }),
}));
vi.mock('../../../../engine/engine.js', () => ({
  engine: {
    store: {
      get: () => ({ loopTries: holder.tries, songAside: holder.songAside }),
    },
  },
}));
vi.mock('../loopActions.js', () => ({ leaveLoop: holder.leaveLoop }));

type Page = { musetricHoldsWindow?: () => boolean };

const setup = (tries: object[], songAside?: Holder['songAside']) => {
  holder.tries = tries;
  holder.songAside = songAside;
  holder.leaveLoop.mockImplementation((next: LoopLeaving['next']) => {
    useProjectStore.getState().setLoopLeaving({ phase: 'asked', next });
  });
  const page: Page = {};
  vi.stubGlobal('window', page);
  const leave = askBeforeClose();
  return { leave, press: () => page.musetricHoldsWindow?.() ?? false };
};

const getLeaving = () => useProjectStore.getState().loopLeaving;

beforeEach(() => {
  useProjectStore.getState().setLoopLeaving(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the close button of the app's window", () => {
  it('closes a window with no finished try', () => {
    const { press } = setup([]);
    expect(press()).toBe(false);
    expect(getLeaving()).toBeUndefined();
  });

  it('asks about finished tries, and the answer closes the window', () => {
    const { press } = setup([{}]);
    expect(press()).toBe(true);
    expect(getLeaving()?.phase).toBe('asked');
    const next = getLeaving()?.next;
    expect(next?.kind).toBe('close');
    if (next?.kind === 'close') {
      next.go();
    }
    expect(holder.close).toHaveBeenCalledOnce();
  });

  it('closes by a second press while the question stands', () => {
    const { press } = setup([{}]);
    expect(press()).toBe(true);
    expect(press()).toBe(false);
  });

  it('asks again once the question was dismissed', () => {
    const { press } = setup([{}]);
    expect(press()).toBe(true);
    useProjectStore.getState().setLoopLeaving(undefined);
    expect(press()).toBe(true);
  });

  it('asks in place of a question about another line', () => {
    const { press } = setup([{}]);
    const range = { fromFrame: 0, toFrame: 48_000 };
    useProjectStore
      .getState()
      .setLoopLeaving({ phase: 'asked', next: { kind: 'loop', range } });
    expect(press()).toBe(true);
    expect(getLeaving()?.next?.kind).toBe('close');
  });

  it('closes after a try that is being kept', () => {
    const { press } = setup([{}]);
    useProjectStore.getState().setLoopLeaving({ phase: 'keeping' });
    expect(press()).toBe(true);
    expect(holder.leaveLoop).not.toHaveBeenCalled();
    expect(getLeaving()?.phase).toBe('keeping');
    expect(getLeaving()?.next?.kind).toBe('close');
    expect(press()).toBe(false);
  });

  it('asks again when the try could not be kept', () => {
    const { press } = setup([{}]);
    expect(press()).toBe(true);
    const next = getLeaving()?.next;
    useProjectStore.getState().setLoopLeaving({ phase: 'failed', next });
    expect(press()).toBe(true);
  });

  it('closes over a piece sung for the microphone', () => {
    const { press } = setup([{}], { loopTries: [] });
    expect(press()).toBe(false);
  });

  it('closes only the calibration over finished tries', () => {
    const { press } = setup([], { loopTries: [{}] });
    useProjectStore.getState().setVoiceCalibrationPrompt('settings');
    expect(press()).toBe(true);
    expect(useProjectStore.getState().voiceCalibrationPrompt).toBeUndefined();
    expect(holder.leaveLoop).not.toHaveBeenCalled();
  });

  it('holds nothing once the song is left', () => {
    const { press, leave } = setup([{}]);
    leave();
    expect(press()).toBe(false);
  });
});
