import { createEngineSessionMachine } from '@musetric/transport';
import { describe, expect, it } from 'vitest';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createEngineCommandQueue } from '../commandQueue.js';
import { stopWhenHalted } from '../haltedStop.js';

const settle = async () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

const open = () => {
  const store = createStore(initialEngineState);
  const session = createEngineSessionMachine(store, () => 'take');
  const queue = createEngineCommandQueue(store);
  const output = { running: true, stops: 0 };
  const followOutputState = () => {
    store.update((state) => {
      state.outputRunning = output.running;
    });
  };
  followOutputState();
  stopWhenHalted({
    store,
    followOutputState,
    stop: () => {
      void queue.runStop(async () => {
        output.stops += 1;
        session.beginStop();
        await settle();
        session.settleStop();
      });
    },
  });
  return {
    store,
    session,
    queue,
    output,
    turn: (running: boolean) => {
      output.running = running;
      followOutputState();
    },
  };
};

describe('a halt of the sound by the browser', () => {
  it('stops a song that plays, once, and nothing plays when it ends', async () => {
    const { store, session, output, turn } = open();
    session.beginPlay();
    session.settlePlay();
    turn(false);
    await settle();
    await settle();
    expect(output.stops).toBe(1);
    expect(store.get().transport.playing).toBe(false);
    turn(true);
    await settle();
    expect(output.stops).toBe(1);
    expect(store.get().transport.playing).toBe(false);
  });

  it('stops nothing while no song plays', async () => {
    const { output, turn } = open();
    turn(false);
    await settle();
    expect(output.stops).toBe(0);
  });

  it('leaves a Play that wakes the output alone', async () => {
    const { store, session, output, turn } = open();
    turn(false);
    session.beginPlay();
    await settle();
    turn(true);
    session.settlePlay();
    await settle();
    expect(output.stops).toBe(0);
    expect(store.get().transport.playing).toBe(true);
  });

  it('reads the output afresh when its event comes after the Play', async () => {
    const { store, session, output, turn } = open();
    turn(false);
    session.beginPlay();
    output.running = true;
    session.settlePlay();
    await settle();
    expect(output.stops).toBe(0);
    expect(store.get().transport.playing).toBe(true);
  });

  it('stops a Play whose sound was halted before it settled', async () => {
    const { session, output, turn } = open();
    session.beginPlay();
    turn(false);
    await settle();
    expect(output.stops).toBe(0);
    session.settlePlay();
    await settle();
    expect(output.stops).toBe(1);
  });

  it('runs a command that waited for the halted Play', async () => {
    const { session, queue, output, turn } = open();
    session.beginPlay();
    turn(false);
    session.settlePlay();
    await Promise.resolve();
    let ran = false;
    await queue.run(async () => {
      ran = true;
      return Promise.resolve();
    });
    expect(output.stops).toBe(1);
    expect(ran).toBe(true);
  });

  it('stops a take that is recorded', async () => {
    const { session, output, turn } = open();
    session.beginTake();
    turn(false);
    await settle();
    expect(output.stops).toBe(0);
    session.settleTake();
    await settle();
    expect(output.stops).toBe(1);
  });
});
