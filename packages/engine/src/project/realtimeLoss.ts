import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { doneNoticeMs, isBuffering, isRecording } from '../state.js';

const warningMs = 5000;
const stopMs = 10_000;
const pulseMs = 1000;
const standMs = 3000;

export type RealtimeLoss = {
  drop: (droppedAt: number) => void;
  open: () => void;
  restored: () => void;
  followPages: (failing: boolean) => void;
  loseSong: () => void;
  forget: () => void;
};

export type CreateRealtimeLossOptions = {
  store: Store<EngineStoreState>;
  reconnect: () => void;
  onLost: () => void;
};

export const createRealtimeLoss = (
  options: CreateRealtimeLossOptions,
): RealtimeLoss => {
  const { store, reconnect, onLost } = options;
  let droppedAt: number | undefined = undefined;
  let starvedAt: number | undefined = undefined;
  let waitedAt: number | undefined = undefined;
  let pagesFailing = false;
  let lost = false;
  let gone = false;
  let shownAt = Date.now();
  let pulsedAt = shownAt;
  let wokeAt = shownAt;
  let timers: number[] = [];
  let noteTimer: number | undefined = undefined;

  const brokeAt = () =>
    droppedAt === undefined || starvedAt === undefined
      ? (droppedAt ?? starvedAt)
      : Math.min(droppedAt, starvedAt);

  const cancel = () => {
    for (const timer of timers) {
      window.clearTimeout(timer);
    }
    timers = [];
  };

  const pulse = () => {
    const now = Date.now();
    const woke = now - pulsedAt > standMs;
    pulsedAt = now;
    if (woke) {
      wokeAt = now;
      cancel();
    }
    return woke;
  };

  const show = () => {
    const broke = brokeAt();
    const since = broke ?? waitedAt;
    if (
      since === undefined ||
      lost ||
      gone ||
      timers.length > 0 ||
      document.visibilityState !== 'visible'
    ) {
      return;
    }
    const lostMs = Date.now() - Math.max(since, shownAt, wokeAt);
    timers = [
      window.setTimeout(() => {
        if (pulse()) {
          show();
          return;
        }
        store.update((state) => {
          state.realtimeNotice = broke === undefined ? 'waiting' : 'unsteady';
        });
      }, warningMs - lostMs),
    ];
    if (broke === undefined) {
      return;
    }
    timers.push(
      window.setTimeout(() => {
        if (pulse()) {
          show();
          return;
        }
        lost = true;
        store.update((state) => {
          state.statuses.realtime = 'error';
          state.realtimeNotice = 'lost';
        });
        onLost();
      }, stopMs - lostMs),
    );
  };

  const lose = () => {
    if (waitedAt !== undefined) {
      waitedAt = undefined;
      cancel();
    }
    pulse();
    show();
  };

  const wait = () => {
    if (isBuffering(store.get())) {
      if (brokeAt() === undefined) {
        waitedAt ??= Date.now();
        show();
      }
      return;
    }
    waitedAt = undefined;
    if (brokeAt() === undefined) {
      cancel();
    }
    store.update((state) => {
      if (state.realtimeNotice === 'waiting') {
        state.realtimeNotice = undefined;
      }
    });
  };

  const heal = () => {
    if (gone) {
      return;
    }
    if (brokeAt() !== undefined) {
      if (!lost) {
        cancel();
        show();
      }
      return;
    }
    lost = false;
    cancel();
    store.update((state) => {
      state.statuses.realtime = 'success';
      if (
        state.realtimeNotice === 'unsteady' ||
        state.realtimeNotice === 'lost'
      ) {
        state.realtimeNotice = 'restoring';
      }
    });
  };

  const restore = () => {
    if (store.get().realtimeNotice !== 'restoring') {
      return;
    }
    window.clearTimeout(noteTimer);
    store.update((state) => {
      state.realtimeNotice = 'restored';
    });
    noteTimer = window.setTimeout(() => {
      store.update((state) => {
        if (state.realtimeNotice === 'restored') {
          state.realtimeNotice = undefined;
        }
      });
    }, doneNoticeMs);
  };

  const hide = () => {
    cancel();
    store.update((state) => {
      if (
        state.realtimeNotice === 'unsteady' ||
        state.realtimeNotice === 'waiting'
      ) {
        state.realtimeNotice = undefined;
      }
    });
  };

  const starve = () => {
    if (pagesFailing && (lost || isBuffering(store.get()))) {
      starvedAt ??= Date.now();
      lose();
      return;
    }
    const starved = starvedAt !== undefined;
    starvedAt = undefined;
    if (starved && droppedAt === undefined) {
      if (pagesFailing) {
        hide();
      } else {
        heal();
        restore();
      }
    }
    wait();
  };

  store.subscribe(isBuffering, starve);

  const tellGone = () => {
    cancel();
    window.clearTimeout(noteTimer);
    store.update((state) => {
      state.statuses.realtime = 'error';
      state.realtimeDown = true;
      state.realtimeNotice = 'gone';
    });
    onLost();
  };

  store.subscribe(isRecording, (recording) => {
    if (gone && !recording) {
      tellGone();
    }
  });

  setInterval(() => {
    if (pulse()) {
      show();
    }
  }, pulseMs);

  document.addEventListener('visibilitychange', () => {
    const shown = document.visibilityState === 'visible';
    if (shown) {
      shownAt = Date.now();
    }
    if (brokeAt() === undefined && waitedAt === undefined) {
      return;
    }
    if (!shown) {
      hide();
      return;
    }
    if (droppedAt !== undefined) {
      reconnect();
    }
    show();
  });

  return {
    drop: (at) => {
      droppedAt ??= at;
      store.update((state) => {
        state.realtimeDown = true;
      });
      lose();
    },
    open: () => {
      droppedAt = undefined;
      store.update((state) => {
        state.realtimeDown = false;
      });
      heal();
      wait();
    },
    restored: restore,
    followPages: (failing) => {
      pagesFailing = failing;
      starve();
    },
    loseSong: () => {
      gone = true;
      if (!isRecording(store.get())) {
        tellGone();
      }
    },
    forget: () => {
      droppedAt = undefined;
      starvedAt = undefined;
      waitedAt = undefined;
      pagesFailing = false;
      lost = false;
      gone = false;
      cancel();
      window.clearTimeout(noteTimer);
      store.update((state) => {
        state.realtimeDown = true;
        state.realtimeNotice = undefined;
      });
    },
  };
};
