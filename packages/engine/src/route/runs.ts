import { type Store } from '../common/store.js';
import { type EngineState, isPlaying } from '../state.js';
import {
  type HearingRun,
  isCalibrationRun,
  isStoppedBy,
  type RouteChange,
} from './table.js';

export const forgetBrokenCalibration = (state: EngineState): void => {
  if (state.routeStop && isCalibrationRun(state.routeStop.run)) {
    state.routeStop = undefined;
  }
};

export type StartedRun = {
  whenStopped: Promise<void>;
  isStopped: () => boolean;
  tellKept: (kept: boolean) => void;
  end: () => void;
};

export type RunWays = {
  stop?: () => void;
  keeps?: () => boolean;
};

export type RunOnRoute = StartedRun & {
  askStopped: () => Promise<boolean>;
};

export type BeginRun = (run: HearingRun, ways?: RunWays) => RunOnRoute;

export type RouteRuns = {
  begin: (run: HearingRun, ways?: RunWays) => StartedRun;
  hears: () => boolean;
  meet: (change: RouteChange) => boolean;
};

type Hearing = {
  run: HearingRun;
  keeps: () => boolean;
  stop: () => void;
};

export const createRouteRuns = (store: Store<EngineState>): RouteRuns => {
  let hearings: Hearing[] = [];

  const forgetStop = () => {
    if (store.get().routeStop) {
      store.update((state) => {
        state.routeStop = undefined;
      });
    }
  };

  store.subscribe(isPlaying, (playing) => {
    if (playing) {
      forgetStop();
    }
  });

  return {
    begin: (run, ways) => {
      forgetStop();
      const stopped = Promise.withResolvers<void>();
      let isStopped = false;
      const own: Hearing = {
        run,
        keeps: () => ways?.keeps?.() ?? false,
        stop: () => {
          isStopped = true;
          stopped.resolve();
          ways?.stop?.();
        },
      };
      hearings = [...hearings, own];
      return {
        whenStopped: stopped.promise,
        isStopped: () => isStopped,
        tellKept: (kept) => {
          const { routeStop } = store.get();
          if (isStopped && routeStop?.run === run && routeStop.kept !== kept) {
            store.update((state) => {
              state.routeStop = { ...routeStop, kept };
            });
          }
        },
        end: () => {
          hearings = hearings.filter((hearing) => hearing !== own);
        },
      };
    },
    hears: () => hearings.length > 0,
    meet: (change) => {
      const stopped = hearings.filter((hearing) =>
        isStoppedBy(hearing.run, change),
      );
      const songStops = stopped.length > 0 || isStoppedBy('song', change);
      const first = stopped.at(0);
      const songPlayed = isPlaying(store.get()) && !store.get().routeStop;
      const run = first?.run ?? (songStops && songPlayed ? 'song' : undefined);
      if (run) {
        const kept = first?.keeps() ?? false;
        store.update((state) => {
          state.routeStop = { device: change.device, run, kept };
        });
      }
      hearings = hearings.filter((hearing) => !stopped.includes(hearing));
      for (const { stop } of stopped) {
        stop();
      }
      return songStops;
    },
  };
};
