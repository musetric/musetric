import { describe, expect, it, vi } from 'vitest';
import { type RouteChange } from '../../route/table.js';
import { isPlaying } from '../../state.js';
import {
  fakeTimeAndStorage,
  type LossStage,
  openLossStage,
} from './lossStage.fixtures.js';
import { sungTry } from './player.fixtures.js';
import { flush } from './seam.fixtures.js';

const changes: RouteChange[] = [
  { device: 'output', became: 'gone' },
  { device: 'output', became: 'takenOver' },
];

const open = async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  const stage = await openLossStage('native');
  return {
    ...stage,
    read: () => {
      const { session, take, routeStop, takeRefusal } = stage.store.get();
      return { session, take, routeStop, takeRefusal };
    },
  };
};

const rests = { session: 'idle', take: 'none', takeRefusal: undefined };

describe('a run that the engine stops before it tells the change', () => {
  fakeTimeAndStorage();

  it.each(changes)(
    'tells the change of a take and not that its output stopped: $became',
    async (change) => {
      const stage = await open();
      await stage.record();
      const endTake = await stage.stopByItself();
      expect(stage.store.get().routeStop).toBeUndefined();
      stage.tell(change);
      const routeStop = { device: 'output', run: 'take', sung: true };
      expect(stage.store.get().routeStop).toEqual(routeStop);
      await endTake();
      await stage.pass(0);
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host).toEqual(['recording.start', 'recording.finish']);
    },
  );

  it.each(
    changes.flatMap((change) => [
      { ...change, seconds: 3.4 },
      { ...change, seconds: 4.8 },
    ]),
  )(
    'keeps a try stopped $seconds s after its count began: $became',
    async (row) => {
      const { seconds, ...change } = row;
      const stage = await open();
      await stage.singTry(seconds);
      const endTry = await stage.stopByItself();
      stage.tell(change);
      await endTry();
      await stage.pass(0);
      const routeStop = { device: 'output', run: 'try', sung: true };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host.at(-1)).toBe('try.keep');
      expect(stage.store.get().loopTries).toMatchObject([sungTry]);
    },
  );

  it.each(changes)(
    'drops a try in the count before its loop and tells no singing: $became',
    async (change) => {
      const stage = await open();
      await stage.singTry(1.5);
      const endTry = await stage.stopByItself();
      stage.tell(change);
      await endTry();
      await stage.pass(0);
      const routeStop = { device: 'output', run: 'try', sung: false };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host.at(-1)).toBe('try.drop');
    },
  );

  it.each(changes)(
    'keeps nothing of a try that measures the volume: $became',
    async (change) => {
      const stage = await open();
      await stage.player.setAside();
      await stage.singTry(4.8);
      const endTry = await stage.stopByItself();
      stage.tell(change);
      await endTry();
      await stage.pass(0);
      const routeStop = { device: 'output', run: 'volume' };
      expect(stage.read()).toEqual({ ...rests, routeStop });
      expect(stage.host.at(-1)).toBe('try.drop');
    },
  );

  it.each([
    ['take', undefined, 'recording.finish'],
    ['try too short to keep', 3.4, 'try.drop'],
    ['try', 4.8, 'try.keep'],
  ])(
    'tells that the output stopped when no change comes until the end of a %s',
    async (_run, seconds, ended) => {
      const stage = await open();
      await (seconds === undefined ? stage.record() : stage.singTry(seconds));
      const end = await stage.stopByItself();
      await end();
      await stage.pass(0);
      const stood = { ...rests, routeStop: undefined, takeRefusal: 'output' };
      expect(stage.read()).toEqual(stood);
      expect(stage.host.at(-1)).toBe(ended);
      stage.tell({ device: 'output', became: 'takenOver' });
      await stage.pass(0);
      expect(stage.read()).toEqual(stood);
    },
  );

  it.each([
    ['take', undefined],
    ['try', 4.8],
  ])(
    'tells no change of a %s that was stopped by a press just before it',
    async (_run, seconds) => {
      const stage = await open();
      await (seconds === undefined ? stage.record() : stage.singTry(seconds));
      const end = stage.holdEnd();
      const stopping = stage.player.stop();
      stage.tell({ device: 'output', became: 'takenOver' });
      await stage.pass(0);
      stage.tell({ device: 'output', became: 'takenOver' });
      await end();
      await stopping;
      expect(stage.read()).toEqual({ ...rests, routeStop: undefined });
    },
  );

  it.each([
    ['plays on after', 'takenOver', 'playing'],
    ['drops', 'gone', 'idle'],
  ] as const)(
    '%s a Play pressed between the stop and the change: %s',
    async (_answer, became, session) => {
      const stage = await open();
      await stage.record();
      const endTake = await stage.stopByItself();
      const playing = stage.player.play();
      stage.tell({ device: 'output', became });
      await endTake();
      await stage.pass(0);
      await playing;
      expect(stage.store.get().session).toBe(session);
      expect(stage.store.get().routeStop).toMatchObject({ run: 'take' });
    },
  );

  const lateChange: RouteChange = { device: 'output', became: 'takenOver' };
  type Order = (stage: LossStage) => Promise<() => Promise<void>>;
  const orders: Record<string, Order> = {
    'the stop, the change, Play': async (stage) => {
      const end = await stage.stopByItself();
      stage.tell(lateChange);
      void stage.player.play();
      return end;
    },
    'the stop, Play, the change': async (stage) => {
      const end = await stage.stopByItself();
      void stage.player.play();
      await flush();
      expect(isPlaying(stage.store.get())).toBe(true);
      stage.tell(lateChange);
      return end;
    },
    'the change, Play': async (stage) => {
      const end = stage.holdLostEnd();
      stage.tell(lateChange);
      void stage.player.play();
      return Promise.resolve(end);
    },
  };

  it.each(
    Object.keys(orders).flatMap((order) => [
      { run: 'take', order },
      { run: 'try', order },
    ]),
  )(
    'tells one message of a $run and one of the song pulled next: $order',
    async (row) => {
      const { run, order } = row;
      const stage = await open();
      await (run === 'take' ? stage.record() : stage.singTry(4.8));
      const end = await orders[order](stage);
      await stage.pass(0);
      await end();
      await stage.pass(0);
      const plays = { ...rests, session: 'playing' };
      const late = { device: 'output', run, sung: true, past: true };
      expect(stage.read()).toEqual({ ...plays, routeStop: late });
      stage.tell({ device: 'output', became: 'gone' });
      await stage.pass(0);
      const song = { device: 'output', run: 'song' };
      expect(stage.read()).toEqual({ ...rests, routeStop: song });
    },
  );
});
