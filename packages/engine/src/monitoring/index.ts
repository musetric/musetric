import { reportMicrophoneFailure } from '../audioSession/access.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type MonitoringState } from '../state.js';
import { type MonitoringBridge, type MonitoringChange } from './protocol.js';

const isOpen = (monitoring: MonitoringState) =>
  monitoring.status === 'opening' ||
  monitoring.status === 'heard' ||
  monitoring.status === 'muted';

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
  bridge?: MonitoringBridge;
};

export const createEngineMonitoring = (
  options: CreateEngineMonitoringOptions,
): EngineMonitoring => {
  const { store, audioSession, bridge } = options;
  let opening = 0;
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

  const follow = (change: MonitoringChange) => {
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

  bridge?.listenMonitoring(follow);

  store.subscribe(
    (state) => state.calibrating,
    (calibrating) => {
      bridge
        ?.setMonitorLevel(calibrating ? 0 : store.get().monitorLevel)
        .catch(report);
    },
  );

  const close = () => {
    opening += 1;
    early = undefined;
    const { monitoring } = store.get();
    if (monitoring.status === 'off') {
      return;
    }
    if (isOpen(monitoring)) {
      bridge?.closeMonitoring().catch(report);
    }
    setMonitoring({ status: 'off' });
  };

  const open = async () => {
    if (!bridge || isOpen(store.get().monitoring)) {
      return;
    }
    opening += 1;
    const mine = opening;
    early = undefined;
    setMonitoring({ status: 'opening' });
    try {
      await audioSession.prepareNativeInput?.();
      const { monitorLevel, monitorReverb, calibrating, microphoneDeviceId } =
        store.get();
      await bridge.setMonitorLevel(calibrating ? 0 : monitorLevel);
      await bridge.setMonitorReverb(monitorReverb);
      const answer = await bridge.openMonitoring(microphoneDeviceId);
      if (mine !== opening) {
        return;
      }
      if (answer.kind === 'refused') {
        if (answer.refusal.kind === 'failed') {
          console.error('The voice is refused:', answer.refusal.reason);
        }
        setMonitoring({ status: 'refused', refusal: answer.refusal });
        return;
      }
      setMonitoring({ status: 'heard', delayMs: answer.delayMs });
      const told = takeEarly();
      if (told) {
        follow(told);
      }
    } catch (error) {
      if (mine !== opening) {
        return;
      }
      setMonitoring({ status: 'off' });
      if (!reportMicrophoneFailure(store, audioSession, error)) {
        console.error('The native engine did not open the voice', error);
      }
    }
  };

  store.subscribe(
    (state) => state.microphoneDeviceId,
    () => {
      if (!isOpen(store.get().monitoring)) {
        return;
      }
      close();
      void open();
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
