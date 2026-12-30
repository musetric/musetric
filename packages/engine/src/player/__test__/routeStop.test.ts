import { describe, expect, it, vi } from 'vitest';
import { type RouteChange } from '../../route/table.js';
import { fakeTimeAndStorage, openLossStage } from './lossStage.fixtures.js';
import { rate, tryPlan } from './player.fixtures.js';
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
      const routeStop = { device: change.device, run: 'take', kept: true };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host).toEqual(['recording.start', 'recording.finish']);
    },
  );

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
      const routeStop = { device: change.device, run: 'take', kept: false };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host).toEqual([]);
    },
  );

  it.each(
    changes.flatMap((change) => [
      { ...change, seconds: 4.2, kept: false, settled: 'try.drop' },
      { ...change, seconds: 4.8, kept: true, settled: 'try.keep' },
    ]),
  )(
    'ends a try sung for $seconds s and tells whether it is kept: $device $became',
    async (row) => {
      const { seconds, kept, settled, ...change } = row;
      const stage = await open();
      await stage.singTry(seconds);
      stage.tell(change);
      const routeStop = { device: change.device, run: 'try', kept };
      expect(stage.store.get().routeStop).toEqual(routeStop);
      await stage.pass(0);
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host.at(-1)).toBe(settled);
    },
  );

  it('tells that a try is kept once it is settled when no frame has shown its last word', async () => {
    const stage = await open();
    await stage.singTry(4.8, false);
    stage.tell(changes[0]);
    await stage.pass(0);
    expect(stage.host.at(-1)).toBe('try.keep');
    expect(stage.store.get().routeStop?.kept).toBe(true);
  });

  it.each(changes)(
    'keeps nothing of a try that measures the volume: $device $became',
    async (change) => {
      const stage = await open();
      const putBack = await stage.player.setAside();
      await stage.singTry(4.8);
      stage.tell(change);
      await stage.pass(0);
      const routeStop = { device: change.device, run: 'volume', kept: false };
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
        routeStop: stops
          ? { device: 'output', run: 'song', kept: false }
          : undefined,
      });
    },
  );
});
