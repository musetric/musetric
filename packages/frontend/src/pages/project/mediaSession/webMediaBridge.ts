import {
  type MediaAction,
  type MediaBridge,
  mediaEventName,
  type MediaState,
} from './mediaBridge.js';
import { createSilentTrackUrl } from './silentTrack.js';

const artist = 'Musetric';
const defaultArtworkUrl = '/media-artwork.png';
const positionToleranceSeconds = 0.25;
const presses = ['click', 'keydown'] as const;

const isAndroid = (): boolean => navigator.userAgent.includes('Android');

const sendAction = (detail: MediaAction) => {
  window.dispatchEvent(new CustomEvent(mediaEventName, { detail }));
};

const isRefusal = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'NotAllowedError';

const startAgain = () => {
  sendAction({ action: 'refresh' });
};

const awaitPress = () => {
  for (const press of presses) {
    window.addEventListener(press, startAgain, { capture: true });
  }
};

const leavePress = () => {
  for (const press of presses) {
    window.removeEventListener(press, startAgain, { capture: true });
  }
};

export const createWebMediaBridge = (session: MediaSession): MediaBridge => {
  const silence = new Audio();
  let silenceUrl: string | undefined = undefined;
  let presented = false;
  let silenceWanted = false;
  let refused = Promise.resolve(false);

  const playSilence = () => {
    silenceWanted = true;
    refused = silence.play().then(() => false, isRefusal);
    void refused.then((again) => {
      if (again && silenceWanted) {
        awaitPress();
      } else {
        leavePress();
      }
    });
  };
  const pauseSilence = () => {
    silenceWanted = false;
    leavePress();
    silence.pause();
  };

  silence.addEventListener('pause', () => {
    void refused.then((ours) => {
      if (!ours && silenceWanted && silence.paused && !silence.ended) {
        sendAction({ action: 'pause' });
      }
    });
  });
  silence.addEventListener('play', () => {
    if (!silenceWanted) {
      silence.pause();
    }
  });

  const setHandlers = () => {
    session.setActionHandler('play', () => {
      sendAction({ action: 'play' });
    });
    session.setActionHandler('pause', () => {
      sendAction({ action: 'pause' });
    });
    session.setActionHandler('seekto', (details) => {
      sendAction({
        action: 'seek',
        positionMs: (details.seekTime ?? 0) * 1000,
      });
    });
  };

  const present = (state: MediaState) => {
    presented = true;
    session.metadata = new MediaMetadata({
      title: state.title,
      artist,
      artwork: [{ src: state.coverUrl ?? defaultArtworkUrl }],
    });
    setHandlers();
  };

  return {
    update: (state) => {
      session.playbackState =
        state.playing && !state.stalled ? 'playing' : 'paused';
      session.setPositionState({
        duration: state.durationMs / 1000,
        playbackRate: state.speed,
        position: state.positionMs / 1000,
      });
      if (!presented) {
        present(state);
      }
      if (state.recording && !isAndroid()) {
        pauseSilence();
        return;
      }
      if (!silenceUrl) {
        silenceUrl = createSilentTrackUrl(state.durationMs);
        silence.src = silenceUrl;
      } else if (silence.error) {
        silence.load();
      }
      const position = state.positionMs / 1000;
      if (Math.abs(silence.currentTime - position) > positionToleranceSeconds) {
        silence.currentTime = position;
      }
      silence.playbackRate = state.speed;
      if (state.playing) {
        playSilence();
      } else {
        pauseSilence();
      }
    },
    clear: () => {
      presented = false;
      pauseSilence();
      silence.removeAttribute('src');
      silence.load();
      if (silenceUrl) {
        URL.revokeObjectURL(silenceUrl);
        silenceUrl = undefined;
      }
      // eslint-disable-next-line musetric/no-null-literal
      session.metadata = null;
      session.playbackState = 'none';
      session.setPositionState();
      for (const action of ['play', 'pause', 'seekto'] as const) {
        // eslint-disable-next-line musetric/no-null-literal
        session.setActionHandler(action, null);
      }
    },
  };
};
