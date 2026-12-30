import { describe, expect, it, vi } from 'vitest';
import { type RouteChange } from '../../route/table.js';
import { fakeTimeAndStorage, openLossStage } from './lossStage.fixtures.js';

const changes: RouteChange[] = [
  { device: 'output', became: 'gone' },
  { device: 'output', became: 'takenOver' },
];
const runs = changes.flatMap((change) => [
  { ...change, run: 'take' },
  { ...change, run: 'try' },
]);

const moves = new Set(['stop', 'seek', 'play']);

const readCommand = (payload: unknown) => {
  if (!(payload instanceof Object) || !('command' in payload)) {
    throw new Error('The order carries no command');
  }
  return payload.command;
};

const open = async (run: string) => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  const stage = await openLossStage('native');
  await (run === 'take' ? stage.record() : stage.singTry(4.8));
  const from = stage.toWorklet.length;
  let stopped: unknown = undefined;
  stage.onPostToWorklet('stop', (payload) => {
    stopped = readCommand(payload);
  });
  return {
    ...stage,
    systemPlays: async () => {
      stage.postToWorklet({
        type: 'play',
        payload: {
          command: stopped,
          revision: stage.seeks.read().revision,
          pauses: 0,
          latencyFrameCount: 0,
          inputLatencyFrameCount: 0,
        },
      });
      await stage.pass(0);
    },
    readMoves: () =>
      stage.toWorklet.filter((type, index) => index >= from && moves.has(type)),
    read: () => {
      const { session, take, motion, routeStop } = stage.store.get();
      return { session, take, motion, routeStop };
    },
  };
};

const plays = { session: 'playing', take: 'none', motion: 'rolling' };

describe('a Play of the system while a take closes', () => {
  fakeTimeAndStorage();

  it.each(runs)(
    'plays on after a $run whose output changed: $became',
    async (row) => {
      const { run, ...change } = row;
      const stage = await open(run);
      const end = stage.holdEnd();
      stage.tell(change);
      await stage.pass(0);
      await stage.systemPlays();
      expect(stage.read()).toMatchObject({ session: 'stopping' });
      await end();
      await stage.pass(0);
      const routeStop = { device: 'output', run, sung: true, past: true };
      expect(stage.read()).toEqual({ ...plays, routeStop });
      expect(stage.readMoves()).toEqual(['stop', 'play']);
    },
  );

  it.each(['take', 'try'])(
    'plays on after a %s that the engine stopped before it told the change',
    async (run) => {
      const stage = await open(run);
      const end = await stage.stopByItself();
      await stage.systemPlays();
      stage.tell({ device: 'output', became: 'takenOver' });
      await stage.pass(0);
      await end();
      await stage.pass(0);
      const routeStop = { device: 'output', run, sung: true, past: true };
      expect(stage.read()).toEqual({ ...plays, routeStop });
      expect(stage.readMoves()).toEqual(['stop', 'play']);
    },
  );

  it.each(['take', 'try'])('plays on after a Stop of a %s', async (run) => {
    const stage = await open(run);
    const end = stage.holdEnd();
    const stopping = stage.player.stop();
    await stage.pass(0);
    await stage.systemPlays();
    await end();
    await stopping;
    expect(stage.read()).toEqual({ ...plays, routeStop: undefined });
    expect(stage.readMoves()).toEqual(['stop', 'play']);
  });
});
