import { type Store } from '../common/store.js';
import { type EngineState, isPlaying } from '../state.js';
import {
  hasJustStopped,
  type HearingRun,
  isCalibrationRun,
  isRecordedRun,
  isStoppedBy,
  type RouteChange,
  type RouteRun,
} from './table.js';

export const forgetBrokenCalibration = (state: EngineState): void => {
  if (state.routeStop && isCalibrationRun(state.routeStop.run)) {
    state.routeStop = undefined;
  }
};

export type StartedRun = {
  whenStopped: Promise<void>;
  isStopped: () => boolean;
  settleSung: (sung: boolean) => void;
  end: () => void;
};

export type RunWays = {
  stop?: () => void;
  hasStoppedItself?: () => boolean;
  readSung?: () => boolean;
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
  readSung: () => boolean | undefined;
  hasStoppedItself: () => boolean;
  stop: () => void;
};

export const createRouteRuns = (store: Store<EngineState>): RouteRuns => {
  let hearings: Hearing[] = [];

  const passStop = (started: RouteRun) => {
    const { routeStop } = store.get();
    if (routeStop) {
      const stays = isRecordedRun(routeStop.run) && !isRecordedRun(started);
      store.update((state) => {
        state.routeStop = stays ? { ...routeStop, past: true } : undefined;
      });
    }
  };

  store.subscribe(isPlaying, (playing) => {
    if (playing) {
      passStop('song');
    }
  });

  return {
    begin: (run, ways) => {
      passStop(run);
      const stopped = Promise.withResolvers<void>();
      let isStopped = false;
      const own: Hearing = {
        run,
        readSung: () => ways?.readSung?.(),
        hasStoppedItself: () => ways?.hasStoppedItself?.() ?? false,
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
        settleSung: (sung) => {
          const { routeStop } = store.get();
          const asked = routeStop?.run === run && routeStop.sung !== undefined;
          if (isStopped && asked) {
            store.update((state) => {
              state.routeStop = { ...routeStop, sung };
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
      const songStops =
        stopped.some((hearing) => !hearing.hasStoppedItself()) ||
        isStoppedBy('song', change);
      const first = stopped.at(0);
      const songPlays = isPlaying(store.get());
      const songPlayed = songPlays && !hasJustStopped(store.get());
      const run = first?.run ?? (songStops && songPlayed ? 'song' : undefined);
      if (run) {
        const sung = first?.readSung();
        const past = (songPlays && !songStops) || undefined;
        store.update((state) => {
          state.routeStop = { device: change.device, run, sung, past };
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
