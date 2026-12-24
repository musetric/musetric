import { type EngineState } from '@musetric/engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeWithSelector } from 'zustand/middleware';
import { createStore } from 'zustand/vanilla';
import { useProjectStore } from '../../store.js';
import { pressRecord } from '../takeActions.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));

const calibrated = { latencySource: 'measured', latencyDevicePairKey: 'a' };
const uncalibrated = { latencySource: 'estimated', latencyDevicePairKey: 'b' };
const stopped = { recording: false, busy: false, buffering: false };

const open = (state: object) => {
  const store = createStore<EngineState>()(
    subscribeWithSelector(() =>
      fake<EngineState>({
        frameCount: 480000,
        statuses: { realtime: 'success' },
        transport: { ...stopped, playing: true },
        recordings: [{ id: 1, active: true }],
        calibrationSkippedPairKeys: [],
        audioOutputChoice: { deviceId: 'chosen' },
        metronomeBeats: [],
        tempoRatio: 1,
        ...state,
      }),
    ),
  );
  const player = { record: vi.fn(), recordTry: vi.fn(), takeBackTry: vi.fn() };
  holder.engine = {
    store: { get: store.getState, subscribe: store.subscribe },
    microphoneAccess: { use: async () => Promise.resolve(true) },
    opened: { sampleRate: 48000 },
    player,
  };
  const settle = async () =>
    new Promise((resolve) => {
      setImmediate(resolve);
    });
  return {
    player,
    press: async () => {
      pressRecord({ projectId: 1, subtitle: [] });
      await settle();
    },
    change: async (next: object) => {
      store.setState(next);
      await settle();
    },
  };
};

describe('a Record pressed while the output still switches', () => {
  beforeEach(() => {
    useProjectStore.setState({
      calibrationPrompt: undefined,
      takeWaiting: false,
    });
  });

  it.each([
    ['record', undefined],
    ['recordTry', { fromFrame: 0, toFrame: 48000 }],
  ] as const)(
    'asks for the calibration of the chosen output, for a %s',
    async (kind, range) => {
      const { player, press, change } = open({ ...calibrated, range });
      await press();
      expect(player[kind]).not.toHaveBeenCalled();
      expect(useProjectStore.getState().takeWaiting).toBe(true);
      await change({ ...uncalibrated, audioOutputChoice: undefined });
      expect(player[kind]).not.toHaveBeenCalled();
      expect(useProjectStore.getState().calibrationPrompt).toBe(kind);
      expect(useProjectStore.getState().takeWaiting).toBe(false);
    },
  );

  it('records without a question when only the output used before has no calibration', async () => {
    const { player, press, change } = open(uncalibrated);
    await press();
    expect(useProjectStore.getState().calibrationPrompt).toBeUndefined();
    await change({ ...calibrated, audioOutputChoice: undefined });
    expect(useProjectStore.getState().calibrationPrompt).toBeUndefined();
    expect(player.record).toHaveBeenCalledOnce();
  });

  it.each([
    ['calibrated', calibrated, undefined, 1],
    ['uncalibrated', uncalibrated, 'record', 0],
  ])(
    'follows the output in use when the switch fails, %s',
    async (_known, used, prompt, records) => {
      const { player, press, change } = open(used);
      await press();
      expect(useProjectStore.getState().calibrationPrompt).toBeUndefined();
      await change({ audioOutputChoice: undefined });
      expect(useProjectStore.getState().calibrationPrompt).toBe(prompt);
      expect(player.record).toHaveBeenCalledTimes(records);
    },
  );

  it.each([
    ['another press', async (stage: ReturnType<typeof open>) => stage.press()],
    [
      'a Stop',
      async (stage: ReturnType<typeof open>) =>
        stage.change({ transport: { ...stopped, playing: false } }),
    ],
    [
      'leaving the project',
      async (stage: ReturnType<typeof open>) =>
        stage.change({ frameCount: undefined }),
    ],
  ])('is cancelled by %s', async (_by, cancel) => {
    const stage = open(calibrated);
    await stage.press();
    await cancel(stage);
    expect(useProjectStore.getState().takeWaiting).toBe(false);
    await stage.change({ audioOutputChoice: undefined });
    expect(stage.player.record).not.toHaveBeenCalled();
  });

  it('is recorded once after more presses during a long switch', async () => {
    const { player, press, change } = open(calibrated);
    await press();
    await press();
    await press();
    expect(useProjectStore.getState().takeWaiting).toBe(true);
    await change({ audioOutputChoice: undefined });
    expect(player.record).toHaveBeenCalledOnce();
  });
});
