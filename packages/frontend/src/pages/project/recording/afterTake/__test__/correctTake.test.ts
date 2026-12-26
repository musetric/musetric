import { beforeEach, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../../store.js';
import { correctTake, type TakeCorrection } from '../correctTake.js';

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
  const keepHeard = vi.fn();
  const microphone = { gainDb: 20, asideDb: 3 };
  const state = {
    transport: { recording: false },
    voiceLevel: microphone,
  };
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
  return {
    state,
    changeTake,
    keepHeard,
    press: async () => correctTake({ projectId: 1, take, addedDb: 2.5 }),
  };
};

const getDone = () => useProjectStore.getState().doneWork;

beforeEach(() => {
  useProjectStore.setState({ visitedProjectId: 1, doneWork: undefined });
});

it('raises the take and then the microphone, and says so', async () => {
  const song = open();
  expect(await song.press()).toBe(true);
  expect(song.changeTake).toHaveBeenLastCalledWith(1, 'take', { gainDb: 14.5 });
  expect(song.keepHeard).toHaveBeenCalledExactlyOnceWith({
    heardDb: 0.5,
    asideDb: 3,
  });
  expect(getDone()).toBe('takeAsLoud');
});

it.each([
  ['failed', false],
  ['missing', true],
] as const)(
  'leaves the microphone when the take is %s',
  async (status, answered) => {
    const song = open();
    song.changeTake.mockResolvedValueOnce({ status });
    expect(await song.press()).toBe(answered);
    expect(song.keepHeard).not.toHaveBeenCalled();
    expect(getDone()).toBeUndefined();
  },
);

it.each([
  ['a new take has begun', { transport: { recording: true } }],
  ['the microphone is another one', { voiceLevel: { gainDb: 20 } }],
])('changes neither when %s before the answer', async (_, change) => {
  const song = open();
  const pressed = song.press();
  Object.assign(song.state, change);
  await pressed;
  expect(song.changeTake).toHaveBeenLastCalledWith(1, 'take', { gainDb: 12 });
  expect(song.keepHeard).not.toHaveBeenCalled();
  expect(getDone()).toBeUndefined();
});

it('says nothing of the correction in another song', async () => {
  const song = open();
  const pressed = song.press();
  useProjectStore.setState({ visitedProjectId: 2 });
  expect(await pressed).toBe(true);
  expect(song.keepHeard).toHaveBeenCalledOnce();
  expect(getDone()).toBeUndefined();
});
