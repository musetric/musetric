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
  const putMicrophoneBack = vi.fn();
  const keepHeard = vi.fn(() => putMicrophoneBack);
  const microphone = { gainDb: 20, asideDb: 3 };
  const state = {
    recordings: [{ id: 7, active: true }],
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
    putMicrophoneBack,
    press: async () => correctTake({ projectId: 1, take, addedDb: 2.5 }),
  };
};

const getCorrected = () => useProjectStore.getState().correctedTake;

beforeEach(() => {
  useProjectStore.setState({ visitedProjectId: 1, correctedTake: undefined });
});

it('raises the take and then the microphone, and Undo gives both back', async () => {
  const song = open();
  expect(await song.press()).toBe(true);
  expect(song.changeTake).toHaveBeenLastCalledWith(1, 'take', { gainDb: 14.5 });
  expect(song.keepHeard).toHaveBeenCalledExactlyOnceWith({
    heardDb: 0.5,
    asideDb: 3,
  });
  expect(getCorrected()).toMatchObject({ recordingId: 7, addedDb: 2.5 });

  song.changeTake.mockResolvedValueOnce({ status: 'failed' });
  await getCorrected()?.putBack();
  expect(song.putMicrophoneBack).not.toHaveBeenCalled();
  expect(getCorrected()).toBeDefined();

  await getCorrected()?.putBack();
  expect(song.changeTake).toHaveBeenLastCalledWith(1, 'take', { gainDb: 12 });
  expect(song.putMicrophoneBack).toHaveBeenCalledOnce();
  expect(getCorrected()).toBeUndefined();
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
    expect(getCorrected()).toBeUndefined();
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
  expect(getCorrected()).toBeUndefined();
});

it('says nothing of the correction in another song', async () => {
  const song = open();
  const pressed = song.press();
  useProjectStore.setState({ visitedProjectId: 2 });
  expect(await pressed).toBe(true);
  expect(song.keepHeard).toHaveBeenCalledOnce();
  expect(getCorrected()).toBeUndefined();
});
