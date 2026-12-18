import { createMicrophoneAudioConstraints } from '@musetric/audio/recording';
import { isWebKit } from '../common/webKit.js';
import { readDesktopSystem } from './desktopSystem.js';
import { setAudioSessionType } from './engineAudioSession.js';
import { type OpeningSettle, settleOpening } from './openingSettle.js';

const idleMs = 180_000;

const holdsBetweenUses = (): boolean =>
  !isWebKit() || readDesktopSystem() === 'macos';

const readListedInput = async (deviceId: string | undefined) => {
  if (!deviceId) {
    return undefined;
  }
  const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(
    (device) => device.kind === 'audioinput' && device.deviceId,
  );
  const listed =
    inputs.length === 0 ||
    inputs.some((device) => device.deviceId === deviceId);
  return listed ? deviceId : undefined;
};

type Holding = {
  deviceId?: string;
  stream: MediaStream;
  track: MediaStreamTrack;
  uses: number;
  dropped: boolean;
  settle: OpeningSettle;
  whenLost: () => Promise<string>;
  drop: (reason: string) => void;
};

export type HeldMicrophoneUse = {
  stream: MediaStream;
  track: MediaStreamTrack;
  whenSettled: () => Promise<void>;
  whenLost: () => Promise<string>;
  release: () => void;
};

export type HeldMicrophone = {
  use: (deviceId: string | undefined) => Promise<HeldMicrophoneUse>;
  keep: () => () => void;
};

export type CreateHeldMicrophoneOptions = {
  getContext: () => AudioContext;
  onPreparing: (preparing: boolean) => void;
};

export const createHeldMicrophone = (
  options: CreateHeldMicrophoneOptions,
): HeldMicrophone => {
  const { getContext, onPreparing } = options;
  let holding: Holding | undefined = undefined;
  let opening = false;
  let preparing = false;
  let keepers = 0;
  let watching = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  let turn: Promise<unknown> = Promise.resolve();

  const follow = () => {
    setAudioSessionType(opening || holding ? 'auto' : 'playback');
    const next = holding !== undefined && !holding.settle.isSettled();
    if (next !== preparing) {
      preparing = next;
      onPreparing(next);
    }
  };

  const fits = (held: Holding, deviceId: string | undefined) =>
    !deviceId ||
    deviceId === held.deviceId ||
    deviceId === held.track.getSettings().deviceId;

  const forget = (held: Holding, reason: string) => {
    held.drop(reason);
    if (holding === held) {
      holding = undefined;
    }
    follow();
  };

  const dropIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    const held = holding;
    if (!held || held.uses > 0) {
      return;
    }
    if (keepers === 0) {
      forget(held, 'No project holds the microphone');
      return;
    }
    if (!holdsBetweenUses()) {
      forget(held, 'The use ended, and iOS holds no microphone between uses');
      return;
    }
    if (document.visibilityState !== 'visible') {
      forget(held, 'The page is hidden');
      return;
    }
    idleTimer = setTimeout(() => {
      if (held.uses === 0) {
        forget(held, 'The microphone was not used for a while');
      }
    }, idleMs);
  };

  const open = async (deviceId: string | undefined): Promise<Holding> => {
    const context = getContext();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: createMicrophoneAudioConstraints({
        deviceId,
        sampleRate: context.sampleRate,
      }),
    });
    const [track] = stream.getAudioTracks();
    const lost = Promise.withResolvers<string>();
    const settle = settleOpening(getContext);
    const held: Holding = {
      deviceId: deviceId || undefined,
      stream,
      track,
      uses: 0,
      dropped: false,
      settle,
      whenLost: async () => lost.promise,
      drop: (reason) => {
        if (held.dropped) {
          return;
        }
        held.dropped = true;
        console.info('The page let the microphone go:', reason);
        settle.stop();
        for (const each of stream.getTracks()) {
          each.stop();
        }
        lost.resolve(reason);
      },
    };
    void settle.whenSettled().then(follow);
    track.addEventListener(
      'ended',
      () => {
        forget(held, 'The browser ended the microphone');
      },
      { once: true },
    );
    return held;
  };

  const hold = async (deviceId: string | undefined) => {
    if (holding && fits(holding, deviceId)) {
      return holding;
    }
    if (holding) {
      forget(holding, 'The microphone moved to another input');
    }
    if (!watching) {
      watching = true;
      document.addEventListener('visibilitychange', dropIdle);
      window.addEventListener('pagehide', (event) => {
        console.info('The page is left, kept by the browser:', event.persisted);
      });
    }
    opening = true;
    follow();
    try {
      holding = await open(deviceId);
      return holding;
    } finally {
      opening = false;
      follow();
    }
  };

  follow();

  return {
    use: async (deviceId) => {
      const next = turn.then(async () => {
        const held = await hold(await readListedInput(deviceId));
        clearTimeout(idleTimer);
        idleTimer = undefined;
        held.uses += 1;
        let released = false;
        return {
          stream: held.stream,
          track: held.track,
          whenSettled: held.settle.whenSettled,
          whenLost: held.whenLost,
          release: () => {
            if (released) {
              return;
            }
            released = true;
            held.uses -= 1;
            dropIdle();
          },
        };
      });
      turn = next.catch(() => undefined);
      return next;
    },
    keep: () => {
      keepers += 1;
      let kept = true;
      return () => {
        if (kept) {
          kept = false;
          keepers -= 1;
          dropIdle();
        }
      };
    },
  };
};
