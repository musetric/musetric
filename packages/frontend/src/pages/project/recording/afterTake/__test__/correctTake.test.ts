import { beforeEach, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../../store.js';
import {
  correctBoth,
  correctTake,
  type TakeCorrection,
} from '../correctTake.js';

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const open = () => {
  const changeTake = vi.fn(async (): Promise<object> =>
    Promise.resolve({ status: 'changed', before: { gainDb: 12 } }),
  );
  const microphone = { gainDb: 20, asideDb: 3 };
  const state = {
    transport: { recording: false },
    voiceLevel: microphone,
  };
  const keepHeard = vi.fn(() => {
    state.voiceLevel = { gainDb: 22.5, asideDb: 3 };
  });
  holder.engine = {
    store: { get: () => state },
    project: { changeTake },
    voiceLevel: { keepHeard },
  };
  const take = fake<TakeCorrection['take']>({
    takeId: 'take',
    gainDb: 12,
    microphone,
  });
  const correction = { projectId: 1, take, addedDb: 2.5 };
  return {
    state,
    changeTake,
    keepHeard,
    press: async () => correctBoth(correction),
    pressCalibrate: async () => correctTake(correction),
  };
};

const getDone = () => useProjectStore.getState().doneWork;

beforeEach(() => {
  useProjectStore.setState({ visitedProjectId: 1, doneWork: undefined });
});

it('raises the take and then the microphone, and says so', async () => {
  const song = open();
  expect(await song.press()).toBe('changed');
  expect(song.changeTake).toHaveBeenLastCalledWith(1, 'take', { gainDb: 14.5 });
  expect(song.keepHeard).toHaveBeenCalledExactlyOnceWith({
    heardDb: 0.5,
    asideDb: 3,
  });
  expect(getDone()).toBe('bothAsLoud');
});

it('says nothing of a microphone that could not go as far as the take', async () => {
  const song = open();
  song.keepHeard.mockReturnValueOnce();
  await song.press();
  expect(song.keepHeard).toHaveBeenCalledOnce();
  expect(getDone()).toBe('takeAsLoud');
});

it('leaves the microphone to the calibration', async () => {
  const song = open();
  expect(await song.pressCalibrate()).toBe('changed');
  expect(song.changeTake).toHaveBeenLastCalledWith(1, 'take', { gainDb: 14.5 });
  expect(song.keepHeard).not.toHaveBeenCalled();
  expect(getDone()).toBe('takeAsLoud');
});

it.each(['failed', 'missing'])(
  'leaves the microphone when the take is %s',
  async (status) => {
    const song = open();
    song.changeTake.mockResolvedValueOnce({ status });
    expect(await song.press()).toBe(status);
    expect(song.keepHeard).not.toHaveBeenCalled();
    expect(getDone()).toBeUndefined();
  },
);

it.each([
  ['a new take has begun', { transport: { recording: true } }],
  ['the microphone is another one', { voiceLevel: { gainDb: 20 } }],
])('raises the take alone when %s before the answer', async (_, change) => {
  const song = open();
  const pressed = song.press();
  Object.assign(song.state, change);
  await pressed;
  expect(song.changeTake).toHaveBeenCalledOnce();
  expect(song.keepHeard).not.toHaveBeenCalled();
});

it('says nothing of the correction in another song', async () => {
  const song = open();
  const pressed = song.press();
  useProjectStore.setState({ visitedProjectId: 2 });
  expect(await pressed).toBe('changed');
  expect(song.keepHeard).toHaveBeenCalledOnce();
  expect(getDone()).toBeUndefined();
});
