import { afterEach, describe, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../store.js';
import {
  createStage,
  fake,
  ownTry,
  sampleRate,
  settle,
} from './voiceCalibration.fixtures.js';

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));

const open = async (state?: object) => {
  const stage = createStage(holder, state);
  const close = stage.calibration.open();
  await settle();
  await settle();
  return { ...stage, close };
};

describe('the calibration by a sung piece', () => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('begins with the line where the song stood', async () => {
    const { calibration, store } = await open();
    expect(calibration.store.getState().piece).toMatchObject({ first: 8 });
    expect(store.getState().range?.fromFrame).toBeCloseTo(9.7 * sampleRate);
  });

  it('brings the microphone to the singer and lets the piece be heard so', async () => {
    const { calibration, store, player, endTry } = await open();
    await calibration.sing();
    expect(calibration.store.getState().step).toBe('singing');
    endTry(-32);
    const { step, heard } = calibration.store.getState();
    expect(step).toBe('done');
    expect(heard?.offsetDb).toBeCloseTo(-12, 1);
    expect(store.getState().voiceLevel.gainDb).toBeCloseTo(22, 1);
    const last = player.setTrackVolume.mock.calls.at(-1);
    expect(last?.at(0)).toBe('recording');
    expect(last?.at(1)).toBeCloseTo(10 ** (12 / 20), 1);
  });

  it('measures a loud microphone turned down and sets it from there', async () => {
    const { calibration, store, endTry } = await open({
      voiceLevel: { gainDb: 30 },
    });
    await calibration.sing();
    expect(store.getState().voiceLevel.gainDb).toBe(10);
    endTry(-32);
    expect(store.getState().voiceLevel.gainDb).toBeCloseTo(22, 1);
    const { sung, heard } = calibration.store.getState();
    expect(sung?.gainDb).toBe(10);
    expect(heard?.addedDb).toBeCloseTo(12, 1);
    expect(heard?.raisedDb).toBeCloseTo(-8, 1);
  });

  it('turns the microphone back up when nothing was measured', async () => {
    const { calibration, store, endTry, close } = await open({
      voiceLevel: { gainDb: 30 },
    });
    const readGain = () => store.getState().voiceLevel.gainDb;
    await calibration.sing();
    calibration.stop();
    expect(readGain()).toBe(30);
    await settle();
    await calibration.sing();
    endTry(-90);
    expect(readGain()).toBe(30);
    await calibration.sing();
    expect(readGain()).toBe(10);
    close();
    expect(readGain()).toBe(30);
  });

  it('changes who is heard where the piece plays', async () => {
    const { calibration, player, endTry } = await open();
    await calibration.sing();
    player.seek.mockClear();
    endTry(-32);
    const from = calibration.store.getState().piece?.fromSeconds ?? 0;
    expect(player.seek.mock.calls).toEqual([[from * sampleRate, 'player']]);
    expect(player.play).toHaveBeenCalledOnce();
    vi.clearAllMocks();
    for (const listening of ['singer', 'singer', 'you'] as const) {
      calibration.listen(listening);
    }
    expect(player.setTrackVolume).toHaveBeenCalledTimes(12);
    expect(player.play).toHaveBeenCalledTimes(3);
    expect(player.seek).not.toHaveBeenCalled();
    expect(player.stop).not.toHaveBeenCalled();
    calibration.listen(undefined);
    expect(player.stop).toHaveBeenCalledOnce();
    expect(calibration.store.getState().listening).toBe('you');
  });

  it('leaves a level set by hand and lets the piece follow it', async () => {
    const { calibration, store, player, endTry } = await open();
    calibration.setByHand();
    await calibration.sing();
    endTry(-32);
    expect(calibration.store.getState()).toMatchObject({
      step: 'done',
      byHand: true,
    });
    expect(store.getState().voiceLevel.gainDb).toBe(10);
    calibration.listen('you');
    store.setState({ voiceLevel: fake({ gainDb: 16 }) });
    expect(calibration.store.getState().heard?.addedDb).toBeCloseTo(6);
    const [track, volume] = player.setTrackVolume.mock.calls.at(-1) ?? [];
    expect(track).toBe('recording');
    expect(volume).toBeCloseTo(10 ** (6 / 20));
  });

  it('says by how much the microphone was brought to the singer', async () => {
    const { calibration, endTry } = await open();
    calibration.setByHand();
    await calibration.sing();
    endTry(-32);
    calibration.matchSinger();
    const readRaisedDb = () => calibration.store.getState().heard?.raisedDb;
    expect(readRaisedDb()).toBeCloseTo(12, 1);
    calibration.matchSinger();
    expect(readRaisedDb()).toBeCloseTo(0);
  });

  it('asks again for another microphone', async () => {
    const { calibration, store, endTry } = await open();
    await calibration.sing();
    endTry(-32);
    store.setState({ voiceLevel: fake({ inputKey: 'other', gainDb: 0 }) });
    expect(calibration.store.getState()).toMatchObject({
      step: 'ask',
      heard: undefined,
    });
    expect(store.getState().loopTries).toEqual([]);
  });

  it('keeps nothing for a microphone chosen while another was sung into', async () => {
    const { calibration, store, endTry } = await open();
    await calibration.sing();
    store.setState({ voiceLevel: fake({ inputKey: 'other', gainDb: 0 }) });
    endTry(-32);
    expect(calibration.store.getState().step).toBe('ask');
    expect(store.getState().voiceLevel.gainDb).toBe(0);
    expect(store.getState().loopTries).toEqual([]);
  });

  it('takes a check by ear for a choice only when it is kept', async () => {
    const { calibration, trial, endTry, close } = await open();
    calibration.setByHand();
    await calibration.sing();
    endTry(-32);
    expect(trial.keep).not.toHaveBeenCalled();
    calibration.keep();
    expect(trial.keep).toHaveBeenCalledOnce();
    expect(trial.end).not.toHaveBeenCalled();
    close();
    expect(trial.end).toHaveBeenCalledOnce();
  });

  it('measures from the end of the piece until its answer', async () => {
    const { calibration, store, player, moveTo, finishTry, endTry } =
      await open();
    await calibration.sing();
    moveTo(12);
    moveTo(7);
    expect(calibration.store.getState().step).toBe('singing');
    store.setState({ loopTryPhase: 'writing' });
    moveTo(20);
    expect(calibration.store.getState().step).toBe('singing');
    moveTo(9.7);
    expect(calibration.store.getState().step).toBe('measuring');
    player.stop.mockClear();
    finishTry();
    expect(player.stop).toHaveBeenCalled();
    expect(calibration.store.getState().step).toBe('measuring');
    vi.clearAllMocks();
    calibration.pick(0);
    calibration.takePicked();
    await calibration.sing();
    expect(player.setRange).not.toHaveBeenCalled();
    expect(player.recordTry).not.toHaveBeenCalled();
    endTry(-32);
    expect(calibration.store.getState().step).toBe('done');
  });

  it('says that too little was heard when only a part was sung', async () => {
    const { calibration, store, endTry } = await open();
    await calibration.sing();
    endTry(-32, 3);
    expect(calibration.store.getState().step).toBe('short');
    expect(store.getState().voiceLevel.gainDb).toBe(10);
    expect(store.getState().loopTries).toEqual([]);
  });

  it('sets nothing by a voice that breaks up', async () => {
    const { calibration, store, player, endTry } = await open();
    await calibration.sing();
    endTry(-14, Infinity, 10);
    expect(calibration.store.getState()).toMatchObject({
      step: 'broken',
      heard: undefined,
      sung: { gainDb: 10 },
    });
    expect(player.play).not.toHaveBeenCalled();
    expect(store.getState().voiceLevel.gainDb).toBe(10);
    expect(store.getState().loopTries).toEqual([]);
  });

  it('keeps the piece until other lines are taken', async () => {
    const { calibration, player } = await open();
    const { piece } = calibration.store.getState();
    player.setRange.mockClear();
    calibration.pick();
    expect(calibration.store.getState().picked).toEqual(piece);
    calibration.pick(0);
    expect(calibration.store.getState()).toMatchObject({
      piece,
      picked: { first: 0 },
    });
    calibration.leavePicking();
    expect(calibration.store.getState()).toMatchObject({
      piece,
      picked: undefined,
    });
    expect(player.setRange).not.toHaveBeenCalled();
  });

  it('leaves the song alone until it is aside', async () => {
    const { calibration, store, player } = createStage(holder, {
      loopTries: [ownTry],
    });
    const close = calibration.open();
    calibration.pick(0);
    calibration.takePicked();
    await calibration.sing();
    close();
    expect(store.getState().loopTries).toEqual([ownTry]);
    expect(player.deleteTry).not.toHaveBeenCalled();
    expect(player.setRange).not.toHaveBeenCalled();
    expect(player.recordTry).not.toHaveBeenCalled();
    await settle();
    await settle();
    expect(player.deleteTry).not.toHaveBeenCalled();
    expect(player.setRange).not.toHaveBeenCalled();
  });

  it('leaves the song alone once it is closed', async () => {
    const { calibration, player, endTry, close } = await open();
    await calibration.sing();
    endTry(-32);
    close();
    vi.clearAllMocks();
    calibration.listen('you');
    calibration.pick(0);
    calibration.takePicked();
    await calibration.sing();
    expect(player.setTrackVolume).not.toHaveBeenCalled();
    expect(player.play).not.toHaveBeenCalled();
    expect(player.setRange).not.toHaveBeenCalled();
    expect(player.recordTry).not.toHaveBeenCalled();
  });

  it.each([
    ['closed', false],
    ['closed and opened again', true],
  ])(
    'drops a press when it is %s while the browser asks',
    async (_, reopened) => {
      const { calibration, player, use, close } = await open({
        microphoneAccess: { status: 'unasked' },
      });
      const answer = Promise.withResolvers<boolean>();
      use.mockReturnValueOnce(answer.promise);
      const sung = calibration.sing();
      expect(useProjectStore.getState().takeWaiting).toBe(true);
      close();
      if (reopened) {
        calibration.open();
        await settle();
        await settle();
      }
      answer.resolve(true);
      await sung;
      expect(player.recordTry).not.toHaveBeenCalled();
      expect(calibration.store.getState().step).toBe('ask');
      expect(useProjectStore.getState().takeWaiting).toBe(false);
    },
  );

  it('sings once the browser allows the microphone', async () => {
    const { calibration, player, use } = await open({
      microphoneAccess: { status: 'unasked' },
    });
    const answer = Promise.withResolvers<boolean>();
    use.mockReturnValueOnce(answer.promise);
    const sung = calibration.sing();
    answer.resolve(true);
    await sung;
    expect(player.recordTry).toHaveBeenCalledTimes(1);
  });

  it('ends the wait of a Record pressed before', async () => {
    useProjectStore.getState().setTakeWaiting(true);
    await open();
    expect(useProjectStore.getState().takeWaiting).toBe(false);
  });

  it('says so when no voice came and keeps the microphone', async () => {
    const { calibration, store, endTry } = await open();
    await calibration.sing();
    endTry(-90);
    expect(calibration.store.getState().step).toBe('silent');
    calibration.setByHand();
    expect(calibration.store.getState()).toMatchObject({
      step: 'ask',
      byHand: true,
    });
    expect(store.getState().voiceLevel.gainDb).toBe(10);
    expect(store.getState().loopTries).toEqual([]);
  });

  it('asks again when the singing is stopped', async () => {
    const { calibration, store } = await open();
    await calibration.sing();
    calibration.stop();
    await settle();
    expect(calibration.store.getState().step).toBe('ask');
    expect(store.getState().voiceLevel.gainDb).toBe(10);
  });

  it('drops what was sung when another piece is chosen', async () => {
    const { calibration, store, endTry } = await open();
    await calibration.sing();
    endTry(-32);
    calibration.pick(5);
    calibration.takePicked();
    expect(calibration.store.getState()).toMatchObject({
      step: 'ask',
      heard: undefined,
      piece: { first: 4 },
    });
    expect(store.getState().loopTries).toEqual([]);
    expect(store.getState().range?.fromFrame).toBeCloseTo(4.7 * sampleRate);
  });

  it('tells when the song is back, for the take that waits for it', async () => {
    const { calibration, putBack, close } = await open();
    const stopped = Promise.withResolvers<undefined>();
    putBack.mockReturnValueOnce(stopped.promise);
    const told = vi.fn();
    void calibration.whenBack().then(told);
    close();
    await settle();
    expect(told).not.toHaveBeenCalled();
    stopped.resolve(undefined);
    await settle();
    expect(told).toHaveBeenCalledOnce();
  });

  it('puts the song back once, however fast it is closed', async () => {
    const { putBack, close } = await open();
    close();
    await settle();
    expect(putBack).toHaveBeenCalledTimes(1);
  });
});
