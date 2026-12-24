import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isRecording } from '../state.js';

const warningMs = 5000;
const stopMs = 10_000;
const noteMs = 3000;
const pulseMs = 1000;
const standMs = 3000;

export type RealtimeLoss = {
  drop: (droppedAt: number) => void;
  open: () => void;
  restored: () => void;
  cut: () => void;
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
  let lost = false;
  let gone = false;
  let shownAt = Date.now();
  let pulsedAt = shownAt;
  let wokeAt = shownAt;
  let timers: number[] = [];
  let noteTimer: number | undefined = undefined;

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
    if (
      droppedAt === undefined ||
      lost ||
      gone ||
      timers.length > 0 ||
      document.visibilityState !== 'visible'
    ) {
      return;
    }
    const lostMs = Date.now() - Math.max(droppedAt, shownAt, wokeAt);
    timers = [
      window.setTimeout(() => {
        if (pulse()) {
          show();
          return;
        }
        store.update((state) => {
          state.realtimeNotice = 'unsteady';
        });
      }, warningMs - lostMs),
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
    ];
  };

  const note = (notice: 'restored' | 'cut') => {
    window.clearTimeout(noteTimer);
    store.update((state) => {
      state.realtimeNotice = notice;
    });
    noteTimer = window.setTimeout(() => {
      store.update((state) => {
        if (state.realtimeNotice === notice) {
          state.realtimeNotice = undefined;
        }
      });
    }, noteMs);
  };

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
    if (droppedAt === undefined) {
      return;
    }
    if (!shown) {
      cancel();
      store.update((state) => {
        if (state.realtimeNotice === 'unsteady') {
          state.realtimeNotice = undefined;
        }
      });
      return;
    }
    reconnect();
    show();
  });

  return {
    drop: (at) => {
      droppedAt ??= at;
      store.update((state) => {
        state.realtimeDown = true;
      });
      pulse();
      show();
    },
    open: () => {
      droppedAt = undefined;
      lost = false;
      cancel();
      store.update((state) => {
        state.statuses.realtime = 'success';
        state.realtimeDown = false;
        if (
          state.realtimeNotice === 'unsteady' ||
          state.realtimeNotice === 'lost'
        ) {
          state.realtimeNotice = 'restoring';
        }
      });
    },
    restored: () => {
      if (store.get().realtimeNotice === 'restoring') {
        note('restored');
      }
    },
    cut: () => {
      note('cut');
    },
    loseSong: () => {
      gone = true;
      if (!isRecording(store.get())) {
        tellGone();
      }
    },
    forget: () => {
      droppedAt = undefined;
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
