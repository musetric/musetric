import { readTransport } from '@musetric/transport';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { type HearingRun, type RouteChange } from '../table.js';
import { createStageRoute, createToldRoute } from './route.fixtures.js';

const outputGone: RouteChange = { device: 'output', became: 'gone' };
const outputTaken: RouteChange = { device: 'output', became: 'takenOver' };
const microphoneGone: RouteChange = { device: 'microphone', became: 'gone' };
const microphoneTaken: RouteChange = {
  device: 'microphone',
  became: 'takenOver',
};
const changes = [outputGone, outputTaken, microphoneGone, microphoneTaken];
const hearingRuns: HearingRun[] = ['take', 'try', 'timing', 'volume', 'clicks'];

const openStage = () => {
  const { listenRoute, tell } = createToldRoute();
  const store = createStore(initialEngineState);
  const setSession = (session: 'idle' | 'playing') => {
    store.update((state) => {
      state.session = session;
      state.motion = session === 'playing' ? 'rolling' : 'stopped';
      state.transport = readTransport(state);
    });
  };
  const leaveRoute = vi.fn(async () => Promise.resolve());
  const route = createStageRoute({ store, audioOutput: { listenRoute } });
  route.start(leaveRoute);
  return {
    route,
    tell,
    leaveRoute,
    play: () => {
      setSession('playing');
    },
    rest: () => {
      setSession('idle');
    },
    routeStop: () => store.get().routeStop,
  };
};

describe('a change of the route', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  it.each(
    hearingRuns.flatMap((run) => changes.map((change) => ({ run, ...change }))),
  )(
    'stops at once a $run whose $device is $became and tells it once',
    (change) => {
      const { run, device, became } = change;
      const stage = openStage();
      const stop = vi.fn();
      const onRoute = stage.route.begin(run, {
        stop,
        readSung: () => 'kept',
      });
      stage.play();
      stage.tell({ device, became });
      expect(onRoute.isStopped()).toBe(true);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(stage.leaveRoute).toHaveBeenCalledTimes(1);
      const told = { device, run, sung: 'kept' };
      expect(stage.routeStop()).toEqual(told);

      stage.tell(outputGone);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(stage.routeStop()).toEqual(told);
    },
  );

  it.each([
    { change: outputGone, stops: true },
    { change: outputTaken, stops: false },
    { change: microphoneGone, stops: false },
    { change: microphoneTaken, stops: false },
  ])(
    'stops a song only when its output is gone: $change.device $change.became',
    (row) => {
      const { change, stops } = row;
      const stage = openStage();
      stage.play();
      stage.tell(change);
      expect(stage.leaveRoute).toHaveBeenCalledTimes(stops ? 1 : 0);
      expect(stage.routeStop()).toEqual(
        stops ? { device: 'output', run: 'song' } : undefined,
      );
    },
  );

  it.each(changes)(
    'tells nothing when nothing was stopped: $device $became',
    (change) => {
      const stage = openStage();
      const ended = stage.route.begin('take');
      ended.end();
      stage.tell(change);
      expect(ended.isStopped()).toBe(false);
      expect(stage.routeStop()).toBeUndefined();
    },
  );

  it.each([
    [outputTaken, microphoneGone],
    [microphoneGone, outputTaken],
    [outputGone, microphoneGone],
    [microphoneGone, outputGone],
  ])(
    'stops a take once when a headset takes both devices: $device first',
    (first, second) => {
      const stage = openStage();
      const stop = vi.fn();
      stage.route.begin('take', { stop, readSung: () => 'kept' });
      stage.play();
      stage.tell(first);
      stage.rest();
      stage.tell(second);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(stage.routeStop()).toEqual({
        device: first.device,
        run: 'take',
        sung: 'kept',
      });
    },
  );

  it.each([
    [outputTaken, microphoneTaken],
    [microphoneTaken, outputTaken],
  ])(
    'says nothing of a headset a song went on in: $device first',
    (first, second) => {
      const stage = openStage();
      stage.play();
      stage.tell(first);
      stage.tell(second);
      expect(stage.leaveRoute).not.toHaveBeenCalled();
      expect(stage.routeStop()).toBeUndefined();
    },
  );

  it('settles what was sung only for the run the change has stopped', () => {
    const stage = openStage();
    const settle = (sung: 'dropped' | undefined, keep: boolean) => {
      const onRoute = stage.route.begin('try', { readSung: () => sung });
      onRoute.settleSung(true);
      expect(stage.routeStop()).toBeUndefined();
      stage.tell(outputTaken);
      onRoute.settleSung(keep);
      return stage.routeStop()?.sung;
    };
    expect(settle(undefined, false)).toBeUndefined();
    expect(settle(undefined, true)).toBe('kept');
    expect(settle('dropped', false)).toBe('dropped');
    expect(settle('dropped', true)).toBe('kept');
  });

  it('is told until the next start of a song or of what hears', () => {
    const stage = openStage();
    const stopTake = () => {
      stage.route.begin('take');
      stage.tell(microphoneGone);
      stage.rest();
      expect(stage.routeStop()?.run).toBe('take');
    };
    stopTake();
    stage.play();
    expect(stage.routeStop()).toBeUndefined();
    stopTake();
    stage.route.begin('timing');
    expect(stage.routeStop()).toBeUndefined();
  });
});
