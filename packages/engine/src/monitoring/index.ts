import { refuseMicrophone } from '../audioSession/access.js';
import {
  type EngineAudioSession,
  type NativePhone,
} from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import {
  isMonitoring,
  isRecording,
  type MonitoringState,
  type MonitoringUnavailable,
} from '../state.js';
import {
  keepVoicePercent,
  loadVoicePercent,
  monitorLevelOf,
} from './headphones.js';
import { type MonitoringBridge, type MonitoringChange } from './protocol.js';
import { findOutputRefusal, getVoiceRoute } from './voiceRoute.js';

const isBusy = (state: EngineStoreState) =>
  isRecording(state) || state.calibrating;

const levelOf = (state: EngineStoreState) =>
  state.calibrating
    ? 0
    : monitorLevelOf(state.voiceLevel.gainDb, state.monitorPercent);

const report = (error: unknown) => {
  console.error('The native engine did not take a change of the voice', error);
};

export type EngineMonitoring = {
  open: () => Promise<void>;
  close: () => void;
  setPercent: (percent: number) => void;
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
  let openedCorrection: number | undefined = undefined;
  let refusedRoute: string | undefined = undefined;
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

  const meetRoute = () => {
    const state = store.get();
    const { monitoring } = state;
    if (!bridge || isMonitoring(state)) {
      return;
    }
    const refusal = findOutputRefusal(state);
    if (refusal) {
      setMonitoring({ status: 'refused', refusal });
      return;
    }
    if (
      monitoring.status === 'refused' &&
      (monitoring.refusal.kind === 'output' ||
        getVoiceRoute(state) !== refusedRoute)
    ) {
      setMonitoring({ status: 'off' });
    }
  };

  const sendLevel = () => {
    if (isMonitoring(store.get())) {
      bridge?.setMonitorLevel(levelOf(store.get())).catch(report);
    }
  };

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

  const preparePhone = async (): Promise<NativePhone> => {
    const prepared = await audioSession.prepareNativeInput?.();
    return {
      model: prepared?.model ?? '',
      builtInIds: prepared?.builtInIds ?? [],
    };
  };

  const start = async (voice: MonitoringBridge) => {
    opening += 1;
    const mine = opening;
    const stale = () => mine !== opening;
    early = undefined;
    setMonitoring({ status: 'opening' });
    try {
      const phone = await preparePhone();
      if (stale()) {
        return;
      }
      await voice.setMonitorLevel(levelOf(store.get()));
      if (stale()) {
        return;
      }
      await voice.setMonitorReverb(store.get().monitorReverb);
      if (stale()) {
        return;
      }
      const { microphoneDeviceId, outputCorrectionFrameCount } = store.get();
      openedDeviceId = microphoneDeviceId;
      openedCorrection = outputCorrectionFrameCount;
      const answer = await voice.openMonitoring(
        openedDeviceId,
        phone,
        mine,
        openedCorrection,
      );
      if (stale()) {
        return;
      }
      if (answer.kind === 'refused') {
        if (answer.refusal.kind === 'failed') {
          console.error('The voice is refused:', answer.refusal.reason);
        }
        refusedRoute = getVoiceRoute(store.get());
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
      if (!refuseMicrophone(store, audioSession, error)) {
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
    meetRoute();
  };

  const open = async () => {
    if (!bridge || isMonitoring(store.get())) {
      return;
    }
    await start(bridge);
  };

  const followRoute = () => {
    const state = store.get();
    if (
      !isMonitoring(state) ||
      isBusy(state) ||
      (state.microphoneDeviceId === openedDeviceId &&
        state.outputCorrectionFrameCount === openedCorrection)
    ) {
      return;
    }
    close();
    void open();
  };

  bridge?.listenMonitoring(follow);
  bridge?.listenEngineOpened(() => {
    if (isMonitoring(store.get())) {
      void start(bridge);
    }
  });
  store.update((state) => {
    state.monitorPercent = loadVoicePercent();
  });
  store.subscribe(levelOf, sendLevel);
  store.subscribe((state) => state.microphoneDeviceId, followRoute);
  store.subscribe((state) => state.outputCorrectionFrameCount, followRoute);
  store.subscribe(isBusy, followRoute);
  store.subscribe(getVoiceRoute, meetRoute);
  meetRoute();

  return {
    open,
    close,
    setPercent: (percent) => {
      store.update((state) => {
        state.monitorPercent = percent;
      });
      keepVoicePercent(percent);
    },
    setReverb: (level) => {
      store.update((state) => {
        state.monitorReverb = level;
      });
      bridge?.setMonitorReverb(level).catch(report);
    },
  };
};
