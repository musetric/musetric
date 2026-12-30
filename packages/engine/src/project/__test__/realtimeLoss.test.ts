import { createEngineSessionMachine } from '@musetric/transport';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { createRealtimeLoss } from '../realtimeLoss.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stubDocument = () => {
  const watchers: (() => void)[] = [];
  const page = { shown: true };
  vi.stubGlobal('document', {
    get visibilityState() {
      return page.shown ? 'visible' : 'hidden';
    },
    addEventListener: (_type: string, watcher: () => void) => {
      watchers.push(watcher);
    },
  });
  return (shown: boolean) => {
    page.shown = shown;
    for (const watcher of watchers) {
      watcher();
    }
  };
};

const stand = (ms: number) => {
  vi.setSystemTime(Date.now() + ms);
};

const createLoss = () => {
  const show = stubDocument();
  const store = createStore<EngineStoreState>(initialEngineState);
  const reconnect = vi.fn();
  const onLost = vi.fn();
  const loss = createRealtimeLoss({ store, reconnect, onLost });
  const { applyMotion } = createEngineSessionMachine(store, () => 'take');
  return {
    show,
    loss,
    move: applyMotion,
    reconnect,
    onLost,
    notice: () => store.get().realtimeNotice,
    status: () => store.get().statuses.realtime,
    down: () => store.get().realtimeDown,
  };
};

it('warns at 5 s of a lost connection and stops at 10 s', () => {
  const page = createLoss();
  page.loss.drop(Date.now());
  vi.advanceTimersByTime(4999);
  expect(page.notice()).toBeUndefined();
  expect(page.down()).toBe(true);

  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('unsteady');
  vi.advanceTimersByTime(4999);
  expect(page.onLost).not.toHaveBeenCalled();

  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('lost');
  expect(page.status()).toBe('error');
  expect(page.onLost).toHaveBeenCalledOnce();
});

it('counts from the moment the host was last heard', () => {
  const page = createLoss();
  vi.advanceTimersByTime(10_000);
  page.loss.drop(Date.now() - 3000);
  vi.advanceTimersByTime(2000);
  expect(page.notice()).toBe('unsteady');
  vi.advanceTimersByTime(5000);
  expect(page.notice()).toBe('lost');
});

it('shows nothing while hidden and counts from the moment it is shown', () => {
  const page = createLoss();
  page.show(false);
  page.loss.drop(Date.now());
  vi.advanceTimersByTime(20_000);
  expect(page.notice()).toBeUndefined();
  expect(page.onLost).not.toHaveBeenCalled();

  page.show(true);
  expect(page.reconnect).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(4999);
  expect(page.notice()).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('unsteady');
  vi.advanceTimersByTime(5000);
  expect(page.notice()).toBe('lost');
  expect(page.onLost).toHaveBeenCalledOnce();
});

it('counts from the wake of a page that stood 13 s, so a host back at once stops nothing', () => {
  const page = createLoss();
  vi.advanceTimersByTime(500);
  const heardAt = Date.now();
  stand(13_000);
  page.loss.drop(heardAt);
  vi.advanceTimersByTime(20);
  page.loss.open();
  vi.advanceTimersByTime(20_000);

  expect(page.notice()).toBeUndefined();
  expect(page.status()).toBe('success');
  expect(page.onLost).not.toHaveBeenCalled();
});

it('warns 5 s after the wake of a page that stood and stops at 10 s when the host stays away', () => {
  const page = createLoss();
  const heardAt = Date.now();
  stand(13_000);
  page.loss.drop(heardAt);
  vi.advanceTimersByTime(4999);
  expect(page.notice()).toBeUndefined();

  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('unsteady');
  vi.advanceTimersByTime(4999);
  expect(page.onLost).not.toHaveBeenCalled();

  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('lost');
  expect(page.onLost).toHaveBeenCalledOnce();
});

it('counts again from the wake when the page stands while it counts a drop', () => {
  const page = createLoss();
  vi.advanceTimersByTime(500);
  page.loss.drop(Date.now());
  vi.advanceTimersByTime(9700);
  expect(page.notice()).toBe('unsteady');

  stand(13_000);
  vi.advanceTimersByTime(300);
  expect(page.onLost).not.toHaveBeenCalled();
  vi.advanceTimersByTime(9999);
  expect(page.notice()).toBe('unsteady');
  expect(page.onLost).not.toHaveBeenCalled();

  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('lost');
  expect(page.onLost).toHaveBeenCalledOnce();
});

it('takes the warning away when the page is hidden and gives it back 5 s after it is shown', () => {
  const page = createLoss();
  page.loss.drop(Date.now());
  vi.advanceTimersByTime(6000);
  page.show(false);
  expect(page.notice()).toBeUndefined();
  vi.advanceTimersByTime(20_000);
  expect(page.onLost).not.toHaveBeenCalled();

  page.show(true);
  vi.advanceTimersByTime(5000);
  expect(page.notice()).toBe('unsteady');
});

it('keeps the error and stops once when the page is hidden and shown after it', () => {
  const page = createLoss();
  page.loss.drop(Date.now());
  vi.advanceTimersByTime(10_000);
  expect(page.notice()).toBe('lost');

  page.show(false);
  expect(page.notice()).toBe('lost');
  page.show(true);
  vi.advanceTimersByTime(20_000);

  expect(page.notice()).toBe('lost');
  expect(page.status()).toBe('error');
  expect(page.onLost).toHaveBeenCalledOnce();
});

it('says the connection is back once the rest reached the host and then takes the note away', () => {
  const page = createLoss();
  page.loss.drop(Date.now());
  vi.advanceTimersByTime(6000);
  page.loss.open();
  expect(page.notice()).toBe('restoring');
  expect(page.down()).toBe(false);
  expect(page.status()).toBe('success');

  page.loss.restored();
  expect(page.notice()).toBe('restored');
  vi.advanceTimersByTime(6000);
  expect(page.notice()).toBeUndefined();
  vi.advanceTimersByTime(20_000);
  expect(page.onLost).not.toHaveBeenCalled();
});

it('says nothing when a page that was left comes back and connects', () => {
  const page = createLoss();
  page.loss.drop(Date.now());
  page.show(false);
  stand(314_000);
  page.show(true);
  expect(page.reconnect).toHaveBeenCalledOnce();
  expect(page.down()).toBe(true);

  vi.advanceTimersByTime(2000);
  page.loss.open();
  page.loss.restored();
  vi.advanceTimersByTime(20_000);
  expect(page.down()).toBe(false);
  expect(page.notice()).toBeUndefined();
  expect(page.onLost).not.toHaveBeenCalled();
});

it('says nothing of a drop shorter than the warning', () => {
  const page = createLoss();
  page.loss.drop(Date.now());
  vi.advanceTimersByTime(2000);
  page.loss.open();
  page.loss.restored();
  vi.advanceTimersByTime(20_000);

  expect(page.notice()).toBeUndefined();
  expect(page.onLost).not.toHaveBeenCalled();
});

it('says nothing of a wait for the sound of 4 s', () => {
  const page = createLoss();
  page.move('buffering');
  vi.advanceTimersByTime(4000);
  page.move('rolling');
  vi.advanceTimersByTime(20_000);

  expect(page.notice()).toBeUndefined();
  expect(page.onLost).not.toHaveBeenCalled();
});

it.each([
  ['the sound comes or a seek finds it', 'rolling'],
  ['the song is stopped', 'stopped'],
  ['a finger holds the song', 'held'],
] as const)(
  'says at 5 s that the song waits, never stops it, and is silent once %s',
  (_name, motion) => {
    const page = createLoss();
    page.move('buffering');
    vi.advanceTimersByTime(4999);
    expect(page.notice()).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(page.notice()).toBe('waiting');
    vi.advanceTimersByTime(7000);
    expect(page.notice()).toBe('waiting');

    page.move(motion);
    expect(page.notice()).toBeUndefined();
    vi.advanceTimersByTime(20_000);
    expect(page.notice()).toBeUndefined();
    expect(page.status()).toBe(initialEngineState.statuses.realtime);
    expect(page.onLost).not.toHaveBeenCalled();
  },
);

it('counts every wait for the sound from its own start', () => {
  const page = createLoss();
  page.move('buffering');
  vi.advanceTimersByTime(4000);
  page.move('rolling');
  page.move('buffering');
  vi.advanceTimersByTime(4999);
  expect(page.notice()).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('waiting');
});

it.each([
  ['pages that fail', 'pages'],
  ['a lost connection', 'connection'],
] as const)(
  'gives the place of the wait to %s, which stops at its own 10 s',
  (_name, reason) => {
    const page = createLoss();
    page.move('buffering');
    vi.advanceTimersByTime(7000);
    if (reason === 'pages') {
      page.loss.followPages(true);
    } else {
      page.loss.drop(Date.now());
    }
    vi.advanceTimersByTime(4999);
    expect(page.notice()).toBe('waiting');
    vi.advanceTimersByTime(1);
    expect(page.notice()).toBe('unsteady');
    vi.advanceTimersByTime(4999);
    expect(page.onLost).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(page.notice()).toBe('lost');
    expect(page.onLost).toHaveBeenCalledOnce();
  },
);

it('takes the wait back when the sound comes while the connection is lost', () => {
  const page = createLoss();
  page.move('buffering');
  vi.advanceTimersByTime(6000);
  page.loss.drop(Date.now());
  vi.advanceTimersByTime(1000);
  expect(page.notice()).toBe('waiting');
  page.move('rolling');
  expect(page.notice()).toBeUndefined();

  vi.advanceTimersByTime(4000);
  expect(page.notice()).toBe('unsteady');
  vi.advanceTimersByTime(5000);
  expect(page.notice()).toBe('lost');
});

it('warns at 5 s of pages that fail while the song waits and says when they are back', () => {
  const page = createLoss();
  page.move('buffering');
  vi.advanceTimersByTime(100);
  page.loss.followPages(true);
  vi.advanceTimersByTime(4999);
  expect(page.notice()).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('unsteady');

  page.loss.followPages(false);
  expect(page.notice()).toBe('restored');
  vi.advanceTimersByTime(20);
  page.move('rolling');
  expect(page.notice()).toBe('restored');
  vi.advanceTimersByTime(6000);
  expect(page.notice()).toBeUndefined();
  expect(page.onLost).not.toHaveBeenCalled();
});

it('counts the wait anew from the end of a loss', () => {
  const page = createLoss();
  page.move('buffering');
  page.loss.followPages(true);
  vi.advanceTimersByTime(6000);
  page.loss.followPages(false);
  vi.advanceTimersByTime(4999);
  expect(page.notice()).toBe('restored');
  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('waiting');
  vi.advanceTimersByTime(20_000);
  expect(page.notice()).toBe('waiting');
  expect(page.onLost).not.toHaveBeenCalled();
});

it('takes the wait away when the page is hidden and says it 5 s after it is shown', () => {
  const page = createLoss();
  page.move('buffering');
  vi.advanceTimersByTime(6000);
  page.show(false);
  expect(page.notice()).toBeUndefined();
  vi.advanceTimersByTime(20_000);
  expect(page.notice()).toBeUndefined();

  page.show(true);
  expect(page.reconnect).not.toHaveBeenCalled();
  vi.advanceTimersByTime(4999);
  expect(page.notice()).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('waiting');
});

it('counts the wait again from the wake of a page that stood', () => {
  const page = createLoss();
  vi.advanceTimersByTime(500);
  page.move('buffering');
  vi.advanceTimersByTime(4700);
  stand(13_000);
  vi.advanceTimersByTime(300);
  expect(page.notice()).toBeUndefined();
  vi.advanceTimersByTime(4999);
  expect(page.notice()).toBeUndefined();

  vi.advanceTimersByTime(1);
  expect(page.notice()).toBe('waiting');
  expect(page.onLost).not.toHaveBeenCalled();
});
