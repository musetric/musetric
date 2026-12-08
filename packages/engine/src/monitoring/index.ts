import { reportMicrophoneFailure } from '../audioSession/access.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import {
  isRecording,
  type MonitoringState,
  type MonitoringUnavailable,
} from '../state.js';
import { type MonitoringBridge, type MonitoringChange } from './protocol.js';

const isOpen = (monitoring: MonitoringState) =>
  monitoring.status === 'opening' ||
  monitoring.status === 'heard' ||
  monitoring.status === 'muted';

const isBusy = (state: EngineStoreState) =>
  isRecording(state) || state.calibrating;

const report = (error: unknown) => {
  console.error('The native engine did not take a change of the voice', error);
};

export type EngineMonitoring = {
  open: () => Promise<void>;
  close: () => void;
  setLevel: (level: number) => void;
  setReverb: (level: number) => void;
};

export type CreateEngineMonitoringOptions = {
  store: Store<EngineStoreState>;
  audioSession: EngineAudioSession;
  monitoring: MonitoringBridge | MonitoringUnavailable;
};

export const createEngineMonitoring = (
  options: CreateEngineMonitoringOptions,
): EngineMonitoring => {
  const { store, audioSession, monitoring: part } = options;
  const bridge = typeof part === 'string' ? undefined : part;
  let opening = 0;
  let openedDeviceId: string | undefined = undefined;
  let early: MonitoringChange | undefined = undefined;

  const takeEarly = (): MonitoringChange | undefined => {
    const told = early;
    early = undefined;
    return told;
  };

  const setMonitoring = (monitoring: MonitoringState) => {
    store.update((state) => {
      state.monitoring = monitoring;
    });
  };

  if (typeof part === 'string') {
    setMonitoring({ status: 'unavailable', reason: part });
  }

  const follow = (change: MonitoringChange) => {
    if (change.opening !== opening) {
      return;
    }
    const { monitoring } = store.get();
    if (monitoring.status === 'opening') {
      early = change;
      return;
    }
    if (monitoring.status !== 'heard' && monitoring.status !== 'muted') {
      return;
    }
    if (change.type === 'monitoringLost') {
      console.error('The voice is lost:', change.reason);
      setMonitoring({ status: 'lost' });
      return;
    }
    if (change.muted) {
      setMonitoring({ status: 'muted', refusal: change.muted });
      return;
    }
    const delayMs =
      change.delayMs ??
      (monitoring.status === 'heard' ? monitoring.delayMs : undefined);
    if (delayMs !== undefined) {
      setMonitoring({ status: 'heard', delayMs });
    }
  };

  const start = async (voice: MonitoringBridge) => {
    opening += 1;
    const mine = opening;
    const stale = () => mine !== opening;
    early = undefined;
    setMonitoring({ status: 'opening' });
    try {
      await audioSession.prepareNativeInput?.();
      if (stale()) {
        return;
      }
      const { monitorLevel, calibrating } = store.get();
      await voice.setMonitorLevel(calibrating ? 0 : monitorLevel);
      if (stale()) {
        return;
      }
      await voice.setMonitorReverb(store.get().monitorReverb);
      if (stale()) {
        return;
      }
      openedDeviceId = store.get().microphoneDeviceId;
      const answer = await voice.openMonitoring(openedDeviceId, mine);
      if (stale()) {
        return;
      }
      if (answer.kind === 'refused') {
        if (answer.refusal.kind === 'failed') {
          console.error('The voice is refused:', answer.refusal.reason);
        }
        setMonitoring({ status: 'refused', refusal: answer.refusal });
        return;
      }
      setMonitoring(
        answer.kind === 'heard'
          ? { status: 'heard', delayMs: answer.delayMs }
          : { status: 'muted', refusal: answer.refusal },
      );
      const told = takeEarly();
      if (told) {
        follow(told);
      }
    } catch (error) {
      if (stale()) {
        return;
      }
      setMonitoring({ status: 'off' });
      if (!reportMicrophoneFailure(store, audioSession, error)) {
        console.error('The native engine did not open the voice', error);
      }
    }
  };

  const close = () => {
    opening += 1;
    early = undefined;
    const { monitoring } = store.get();
    if (monitoring.status === 'off' || monitoring.status === 'unavailable') {
      return;
    }
    bridge?.closeMonitoring().catch(report);
    setMonitoring({ status: 'off' });
  };

  const open = async () => {
    if (!bridge || isOpen(store.get().monitoring)) {
      return;
    }
    await start(bridge);
  };

  const followMicrophone = () => {
    const state = store.get();
    if (
      !isOpen(state.monitoring) ||
      isBusy(state) ||
      state.microphoneDeviceId === openedDeviceId
    ) {
      return;
    }
    close();
    void open();
  };

  bridge?.listenMonitoring(follow);
  bridge?.listenEngineOpened(() => {
    if (isOpen(store.get().monitoring)) {
      void start(bridge);
    }
  });
  store.subscribe((state) => state.microphoneDeviceId, followMicrophone);
  store.subscribe(isBusy, followMicrophone);
  store.subscribe(
    (state) => state.calibrating,
    (calibrating) => {
      bridge
        ?.setMonitorLevel(calibrating ? 0 : store.get().monitorLevel)
        .catch(report);
    },
  );

  return {
    open,
    close,
    setLevel: (level) => {
      store.update((state) => {
        state.monitorLevel = level;
      });
      if (!store.get().calibrating) {
        bridge?.setMonitorLevel(level).catch(report);
      }
    },
    setReverb: (level) => {
      store.update((state) => {
        state.monitorReverb = level;
      });
      bridge?.setMonitorReverb(level).catch(report);
    },
  };
};
