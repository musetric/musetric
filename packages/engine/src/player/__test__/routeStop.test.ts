import { describe, expect, it, vi } from 'vitest';
import { type RouteChange } from '../../route/table.js';
import { fakeTimeAndStorage, openLossStage } from './lossStage.fixtures.js';
import { rate, sungTry, tryPlan } from './player.fixtures.js';
import { flush } from './seam.fixtures.js';

const changes: RouteChange[] = [
  { device: 'output', became: 'gone' },
  { device: 'output', became: 'takenOver' },
  { device: 'microphone', became: 'gone' },
  { device: 'microphone', became: 'takenOver' },
];
const line = { fromFrame: rate, toFrame: 3 * rate };

const open = async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  const stage = await openLossStage('native');
  return {
    ...stage,
    singTry: async (seconds: number, drawn = true) => {
      stage.player.openLoop(line);
      const recording = stage.player.recordTry(1, tryPlan);
      await flush();
      stage.microphone.open();
      await recording;
      await stage.run(Math.round((seconds * rate) / 128));
      if (drawn) {
        await stage.frame();
      }
    },
    read: () => {
      const { session, take, routeStop, takeRefusal } = stage.store.get();
      return { session, take, routeStop, takeRefusal };
    },
  };
};

const rests = { session: 'idle', take: 'none', takeRefusal: undefined };

describe('the player when a device of its route changes', () => {
  fakeTimeAndStorage();

  it.each(changes)(
    'ends a take and keeps what was sung: $device $became',
    async (change) => {
      const stage = await open();
      await stage.record();
      stage.tell(change);
      await stage.pass(0);
      const routeStop = { device: change.device, run: 'take', sung: true };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host).toEqual(['recording.start', 'recording.finish']);
    },
  );

  it('keeps the word of a take while it is heard, and tells of the song a pull then stops', async () => {
    const stage = await open();
    await stage.record();
    stage.tell({ device: 'output', became: 'takenOver' });
    await stage.pass(0);
    const take = { device: 'output', run: 'take', sung: true };
    await stage.player.play();
    expect(stage.read()).toEqual({
      ...rests,
      session: 'playing',
      routeStop: { ...take, past: true },
    });
    stage.tell({ device: 'output', became: 'gone' });
    await stage.pass(0);
    const routeStop = { device: 'output', run: 'song' };
    expect(stage.read()).toEqual({ ...rests, routeStop });
  });

  it.each(changes)(
    'records nothing of a take that still waits for its microphone: $device $became',
    async (change) => {
      const stage = await open();
      const recording = stage.player.record(1);
      await flush();
      stage.tell(change);
      stage.microphone.open();
      await stage.pass(0);
      await recording;
      const routeStop = { device: change.device, run: 'take', sung: false };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host).toEqual([]);
    },
  );

  it.each(changes)(
    'tells no singing of a take whose song has not begun to sound: $device $became',
    async (change) => {
      const stage = await open();
      const recording = stage.player.record(1);
      await flush();
      stage.microphone.open();
      await vi.waitFor(() => {
        expect(stage.host).toEqual(['recording.start']);
      });
      stage.tell(change);
      await stage.pass(0);
      await recording;
      const routeStop = { device: change.device, run: 'take', sung: false };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host).toEqual(['recording.start', 'recording.finish']);
      expect(stage.hostFrames()).toBe(0);
    },
  );

  it.each(changes)(
    'drops a try in the count before its loop and tells no singing: $device $became',
    async (change) => {
      const stage = await open();
      await stage.singTry(1.5);
      expect(stage.store.get().loopTryPhase).toBe('armed');
      stage.tell(change);
      await stage.pass(0);
      const routeStop = { device: change.device, run: 'try', sung: false };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host.at(-1)).toBe('try.drop');
      expect(stage.store.get().loopTries).toEqual([]);
    },
  );

  it.each(changes)(
    'answers as a song between two tries: $device $became',
    async (change) => {
      const stage = await open();
      await stage.singTry(5.5);
      await stage.pass(0);
      expect(stage.host.at(-1)).toBe('try.keep');
      expect(stage.store.get().session).toBe('playing');
      stage.tell(change);
      await stage.pass(0);
      const stops = change.device === 'output' && change.became === 'gone';
      expect(stage.read()).toEqual({
        ...rests,
        session: stops ? 'idle' : 'playing',
        routeStop: stops ? { device: 'output', run: 'song' } : undefined,
      });
    },
  );

  it.each(
    changes.flatMap((change) => [
      { ...change, seconds: 3.4 },
      { ...change, seconds: 4.8 },
    ]),
  )(
    'keeps a try stopped $seconds s after its count began: $device $became',
    async (row) => {
      const { seconds, ...change } = row;
      const stage = await open();
      await stage.singTry(seconds);
      stage.tell(change);
      const routeStop = { device: change.device, run: 'try', sung: true };
      expect(stage.store.get().routeStop).toEqual(routeStop);
      await stage.pass(0);
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host.at(-1)).toBe('try.keep');
      expect(stage.store.get().loopTries).toMatchObject([sungTry]);
    },
  );

  it('tells that a try is kept once it is settled when no frame has shown its beginning', async () => {
    const stage = await open();
    await stage.singTry(4.8, false);
    stage.tell(changes[0]);
    await stage.pass(0);
    expect(stage.host.at(-1)).toBe('try.keep');
    expect(stage.store.get().routeStop?.sung).toBe(true);
  });

  it.each(changes)(
    'keeps nothing of a try that measures the volume: $device $became',
    async (change) => {
      const stage = await open();
      const putBack = await stage.player.setAside();
      await stage.singTry(4.8);
      stage.tell(change);
      await stage.pass(0);
      const routeStop = { device: change.device, run: 'volume' };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host.at(-1)).toBe('try.drop');

      await putBack();
      expect(stage.store.get().routeStop).toEqual(routeStop);
      await stage.player.setAside();
      expect(stage.store.get().routeStop).toBeUndefined();
    },
  );

  it.each(changes)(
    'stops a song only without its output: $device $became',
    async (change) => {
      const stage = await open();
      await stage.player.play();
      stage.tell(change);
      await stage.pass(0);
      const stops = change.device === 'output' && change.became === 'gone';
      expect(stage.read()).toEqual({
        ...rests,
        session: stops ? 'idle' : 'playing',
        routeStop: stops ? { device: 'output', run: 'song' } : undefined,
      });
    },
  );
});
