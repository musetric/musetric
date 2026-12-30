import { afterEach, describe, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../store.js';
import {
  asLoud,
  createStage,
  fake,
  openStage,
  ownTry,
  quiet,
  sampleRate,
  settle,
  silent,
} from './voiceCalibration.fixtures.js';

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../../../log/pageLog.js', () => ({ pageLog: { write: vi.fn() } }));
vi.mock('../../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));

const open = async (state?: object) => openStage(holder, state);

describe('the volume of the microphone by a sung piece', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('begins with the line where the song stood', async () => {
    const { read, store } = await open();
    expect(read().piece).toMatchObject({ first: 8 });
    expect(store.getState().range?.fromFrame).toBeCloseTo(9.7 * sampleRate);
  });

  it('puts the handle 2 dB over the singer and plays what was sung round', async () => {
    const stage = await open();
    const { calibration, read, player, endTry } = stage;
    await calibration.sing();
    expect(read().step).toBe('singing');
    player.seek.mockClear();
    await endTry(quiet);
    expect(read()).toMatchObject({ step: 'open', heard: { gainDb: 10 } });
    expect(stage.readGain()).toBeCloseTo(24, 1);
    expect(stage.readVolume()).toBeCloseTo(10 ** (14 / 20), 1);
    const from = (read().piece?.fromSeconds ?? 0) * sampleRate;
    expect(player.seek.mock.calls).toEqual([[from, 'player']]);
    expect(player.play).toHaveBeenCalledOnce();
  });

  it('measures a loud microphone turned down and sets it from there', async () => {
    const { calibration, readGain, endTry } = await open({
      voiceLevel: { gainDb: 30 },
    });
    await calibration.sing();
    expect(readGain()).toBe(10);
    await endTry(quiet);
    expect(readGain()).toBeCloseTo(24, 1);
  });

  it('turns the microphone back up when nothing was measured', async () => {
    const { calibration, readGain, endTry, close } = await open({
      voiceLevel: { gainDb: 30 },
    });
    await calibration.sing();
    calibration.stop();
    await settle();
    expect(readGain()).toBe(30);
    await calibration.sing();
    await endTry(silent);
    expect(readGain()).toBe(30);
    await calibration.sing();
    expect(readGain()).toBe(10);
    close();
    expect(readGain()).toBe(30);
  });

  it('moves the handle and its mark while the voice is heard', async () => {
    const { calibration, readHandle, readGain, singLive } = await open();
    await calibration.sing();
    singLive({ ...quiet, seconds: 0.4 });
    expect(readHandle()).toEqual({ gainDb: 10, markDb: undefined });
    singLive({ ...quiet, seconds: 2 });
    const { gainDb, markDb } = readHandle();
    expect(gainDb).toBeGreaterThan(20);
    expect(markDb).toBe(gainDb);
    expect(readGain()).toBe(10);
  });

  it('keeps a hand of the singing in the window until its end', async () => {
    const stage = await open();
    const { calibration, readHandle, readGain, voiceLevel } = stage;
    await calibration.sing();
    calibration.turn(16);
    stage.singLive({ ...quiet, seconds: 3 });
    expect(readHandle()).toMatchObject({ gainDb: 16 });
    expect(voiceLevel.setGain).not.toHaveBeenCalled();
    expect(readGain()).toBe(10);
    await stage.endTry(quiet);
    expect(readGain()).toBeCloseTo(16);
    expect(readHandle().markDb).toBeCloseTo(24, 1);
    expect(stage.readVolume()).toBeCloseTo(10 ** (6 / 20), 1);
  });

  it.each([-20, 0, 20, 45])(
    'sets what is sung next from %i dB too, where a hand had put it',
    async (from) => {
      const { calibration, readHandle, readGain, endTry } = await open();
      await calibration.sing();
      await endTry(asLoud);
      calibration.turn(from);
      expect(readGain()).toBe(from);
      await calibration.sing();
      expect(readHandle().gainDb).toBe(from);
      const underQuiet = 10 - readGain();
      await endTry({ level: quiet.level - underQuiet });
      expect(readGain()).toBeCloseTo(24, 1);
      expect(readHandle().gainDb).toBeCloseTo(24, 1);
    },
  );

  it('goes back to where a hand had put it when another singing gives nothing', async () => {
    const { calibration, readHandle, readGain, singLive, endTry } =
      await open();
    calibration.turn(16);
    await calibration.sing();
    await endTry(silent);
    expect(readHandle().gainDb).toBe(16);
    await calibration.sing();
    await endTry(quiet);
    calibration.turn(45);
    await calibration.sing();
    singLive({ ...quiet, seconds: 3 });
    calibration.stop();
    await settle();
    expect(readGain()).toBe(45);
    expect(readHandle().gainDb).toBe(45);
  });

  it('plays at most 12 dB over what was found, however far the handle goes', async () => {
    const { calibration, readGain, readVolume, endTry } = await open();
    await calibration.sing();
    await endTry(asLoud);
    calibration.turn(45);
    expect(readGain()).toBe(45);
    expect(readVolume()).toBeCloseTo(10 ** (14 / 20), 1);
  });

  it('takes a guess of the hand for a choice only when it is kept', async () => {
    const { calibration, readHandle, readGain } = await open();
    calibration.turn(16);
    expect(readHandle().gainDb).toBe(16);
    expect(readGain()).toBe(10);
    calibration.keep();
    expect(readGain()).toBe(16);
  });

  it('never leaves both without a sound', async () => {
    const { calibration, read, endTry } = await open();
    await calibration.sing();
    await endTry(quiet);
    const pressed = (['singer', 'singer', 'you', 'singer'] as const).map(
      (name) => {
        calibration.listen(name);
        return read().listening;
      },
    );
    expect(pressed).toEqual(['you', 'both', 'singer', 'you']);
  });

  it('goes round to where the singing was stopped', async () => {
    const { calibration, store, read, endTry } = await open();
    await calibration.sing();
    calibration.stop();
    expect(read().step).toBe('measuring');
    await endTry({ ...quiet, seconds: 6 });
    const { piece, heard } = read();
    expect(heard?.toSeconds).toBeCloseTo((piece?.fromSeconds ?? 0) + 6);
    expect(store.getState().range?.toFrame).toBeCloseTo(15.7 * sampleRate);
  });

  it('goes back to what was sung before when another singing gives nothing', async () => {
    const { calibration, read, readGain, player, endTry } = await open();
    await calibration.sing();
    await endTry(quiet);
    const { heard } = read();
    await calibration.sing();
    calibration.stop();
    await settle();
    expect(read()).toMatchObject({ step: 'open', heard, missed: undefined });
    await calibration.sing();
    await endTry(silent);
    expect(read()).toMatchObject({ step: 'open', heard, missed: 'silent' });
    expect(readGain()).toBeCloseTo(24, 1);
    expect(player.deleteTry).not.toHaveBeenCalledWith(heard?.tryId);
    expect(player.selectTry).toHaveBeenLastCalledWith(heard?.tryId);
  });

  it('begins anew for another microphone', async () => {
    const { calibration, store, read, endTry } = await open();
    await calibration.sing();
    await endTry(quiet);
    calibration.turn(16);
    store.setState({ voiceLevel: fake({ inputKey: 'other', gainDb: 0 }) });
    expect(read()).toMatchObject({ heard: undefined, hand: undefined });
    expect(store.getState().loopTries).toEqual([]);
  });

  it.each(['while it counts', 'while it is sung', 'before it is measured'])(
    'keeps and plays nothing when a device changes %s, not even what was sung before',
    async (when) => {
      const stage = await open();
      const { calibration, store, read, player, voiceLevel } = stage;
      await calibration.sing();
      await stage.endTry(quiet);
      calibration.turn(16);
      await calibration.sing();
      if (when !== 'while it counts') {
        stage.singLive(quiet);
      }
      if (when === 'before it is measured') {
        stage.finishTry(quiet);
        await settle();
      }
      vi.clearAllMocks();
      stage.leaveRoute();
      await settle();
      expect(read()).toMatchObject({
        step: 'open',
        heard: undefined,
        missed: undefined,
        hand: undefined,
      });
      expect(voiceLevel.keepHeard).not.toHaveBeenCalled();
      expect(voiceLevel.setGain).not.toHaveBeenCalled();
      expect(player.play).not.toHaveBeenCalled();
      expect(store.getState().loopTries).toEqual([]);
      expect(store.getState().routeStop?.run).toBe('volume');

      await calibration.sing();
      expect(read().step).toBe('singing');
      expect(store.getState().routeStop).toBeUndefined();
    },
  );

  it.each(['before', 'during'])(
    'leaves another microphone at its own number after a hand %s the singing',
    async (when) => {
      const { calibration, readGain, readHandle, voiceLevel, leaveRoute } =
        await open();
      if (when === 'before') {
        calibration.turn(16);
      }
      await calibration.sing();
      if (when === 'during') {
        calibration.turn(16);
      }
      leaveRoute();
      voiceLevel.plug('other', 30);
      await settle();
      expect(readGain()).toBe(30);
      expect(readHandle()).toEqual({ gainDb: 30, markDb: 30 });
    },
  );

  it('measures from the end of the piece until its answer', async () => {
    const stage = await open();
    const { calibration, store, read, player, moveTo } = stage;
    await calibration.sing();
    moveTo(12);
    moveTo(7);
    expect(read().step).toBe('singing');
    store.setState({ loopTryPhase: 'writing' });
    moveTo(20);
    expect(read().step).toBe('singing');
    moveTo(9.7);
    expect(read().step).toBe('measuring');
    stage.finishTry(quiet);
    await settle();
    expect(read().step).toBe('measuring');
    vi.clearAllMocks();
    calibration.choose(0);
    await calibration.sing();
    expect(player.setRange).not.toHaveBeenCalled();
    expect(player.recordTry).not.toHaveBeenCalled();
  });

  it('drops what was sung when another line is chosen', async () => {
    const { calibration, store, read, endTry } = await open();
    await calibration.sing();
    await endTry(quiet);
    calibration.choose(5);
    expect(read()).toMatchObject({ heard: undefined, piece: { first: 4 } });
    expect(store.getState().loopTries).toEqual([]);
    expect(store.getState().range?.fromFrame).toBeCloseTo(4.7 * sampleRate);
  });

  it('leaves the song alone until it is aside', async () => {
    const { calibration, store, player } = createStage(holder, {
      loopTries: [ownTry],
    });
    const close = calibration.open();
    calibration.choose(0);
    await calibration.sing();
    close();
    await settle();
    await settle();
    expect(store.getState().loopTries).toEqual([]);
    expect(player.deleteTry).not.toHaveBeenCalled();
    expect(player.setRange).not.toHaveBeenCalled();
    expect(player.recordTry).not.toHaveBeenCalled();
  });

  it('leaves the song alone once it is closed', async () => {
    const { calibration, player, endTry, close } = await open();
    await calibration.sing();
    await endTry(quiet);
    close();
    vi.clearAllMocks();
    calibration.listen('you');
    calibration.choose(0);
    calibration.play();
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
      const { calibration, read, player, use, close } = await open({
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
      expect(read().step).toBe('open');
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
