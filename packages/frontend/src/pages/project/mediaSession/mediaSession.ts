import {
  type EngineState,
  isPlaying,
  isRecording,
  isSongWaiting,
} from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { canStartPlayback } from '../buttons/playback.js';
import {
  type MediaAction,
  type MediaBridge,
  mediaEventName,
  type MediaState,
} from './mediaBridge.js';
import { createWebMediaBridge } from './webMediaBridge.js';

type NativeMediaBridge = {
  update: (state: string) => void;
  clear: () => void;
};

declare const MusetricMedia: NativeMediaBridge | undefined;

const driftMilliseconds = 500;

export const getMediaBridge = (): MediaBridge | undefined => {
  if (engine.opened.card !== 'page') {
    return undefined;
  }
  if (typeof MusetricMedia !== 'undefined') {
    const native = MusetricMedia;
    return {
      update: (state) => {
        native.update(JSON.stringify(state));
      },
      clear: () => {
        native.clear();
      },
    };
  }
  return 'mediaSession' in navigator
    ? createWebMediaBridge(navigator.mediaSession)
    : undefined;
};

const isMediaAction = (detail: unknown): detail is MediaAction =>
  detail instanceof Object && 'action' in detail;

const isStalled = (state: EngineState): boolean =>
  (isPlaying(state) && state.outputStanding) || isSongWaiting(state);

type PublishedPosition = {
  positionMs: number;
  at: number;
  speed: number;
};

export const subscribeMediaSession = (
  bridge: MediaBridge,
  title: string,
  coverUrl: string | undefined,
): (() => void) => {
  const { sampleRate } = engine.opened;
  const toMilliseconds = (frame: number) =>
    Math.round((frame / sampleRate) * 1000);
  let shown = false;
  let published: PublishedPosition | undefined = undefined;

  const tellBridge = (state: MediaState) => {
    try {
      bridge.update(state);
    } catch (error) {
      console.error('Failed to update the system media card', error);
    }
  };

  const publish = () => {
    const state = engine.store.get();
    if (!state.frameCount || (!shown && !isPlaying(state))) {
      return;
    }
    shown = true;
    const positionMs = toMilliseconds(engine.player.readHeardFrame());
    const stalled = isStalled(state);
    published = {
      positionMs,
      at: performance.now(),
      speed: isPlaying(state) && !stalled ? state.tempoRatio : 0,
    };
    tellBridge({
      title,
      coverUrl,
      durationMs: toMilliseconds(state.frameCount),
      positionMs,
      playing: isPlaying(state),
      stalled,
      recording: isRecording(state),
      speed: state.tempoRatio,
    });
  };

  const publishPosition = () => {
    if (!engine.store.get().frozen) {
      publish();
    }
  };

  const follow = () => {
    if (!published || engine.store.get().frozen) {
      return;
    }
    const actual = toMilliseconds(engine.player.readHeardFrame());
    if (published.speed === 0) {
      const backMs = published.positionMs - actual;
      const dips =
        isPlaying(engine.store.get()) &&
        backMs > 0 &&
        backMs <= driftMilliseconds;
      if (backMs !== 0 && !dips) {
        publish();
      }
      return;
    }
    const expected =
      published.positionMs +
      (performance.now() - published.at) * published.speed;
    if (Math.abs(actual - expected) > driftMilliseconds) {
      publish();
    }
  };

  const handleAction = (event: Event) => {
    if (!(event instanceof CustomEvent) || !isMediaAction(event.detail)) {
      return;
    }
    const { action, positionMs } = event.detail;
    if (action === 'refresh') {
      publishPosition();
      return;
    }
    if (action === 'play') {
      if (
        canStartPlayback(engine.store.get()) &&
        engine.store.get().outputRunning
      ) {
        void engine.player.play();
      }
      return;
    }
    if (action === 'pause') {
      void engine.player.stop();
      return;
    }
    if (positionMs !== undefined) {
      engine.player.seek(
        Math.round((positionMs / 1000) * sampleRate),
        'player',
      );
    }
  };

  const clear = () => {
    bridge.clear();
  };

  window.addEventListener(mediaEventName, handleAction);
  window.addEventListener('pagehide', clear);
  const unsubscribes = [
    engine.store.subscribe(isPlaying, publish),
    engine.store.subscribe(isRecording, publish),
    engine.store.subscribe(isStalled, publish),
    engine.store.subscribe((state) => state.tempoRatio, publish),
    engine.seeks.subscribe(publishPosition),
    engine.store.subscribe((state) => state.frozen, publishPosition),
    engine.position.subscribe(follow),
  ];

  return () => {
    window.removeEventListener(mediaEventName, handleAction);
    window.removeEventListener('pagehide', clear);
    for (const unsubscribe of unsubscribes) {
      unsubscribe();
    }
    clear();
  };
};
