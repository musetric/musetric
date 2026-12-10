import {
  getAudioDeviceKey,
  resolveAudioInputDevice,
} from '@musetric/audio/recording';
import { reportMicrophoneFailure } from '../audioSession/access.js';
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
import { type MonitoringBridge, type MonitoringChange } from './protocol.js';
import {
  createVoiceLevelStore,
  measureVoiceLevel,
  type VoiceLevel,
  type VoiceLevelMeasure,
} from './voiceLevel.js';

const isBusy = (state: EngineStoreState) =>
  isRecording(state) || state.calibrating;

const routeOf = (state: EngineStoreState) => {
  const device = resolveAudioInputDevice(state.audioDevices, {
    explicitDeviceId: state.microphoneDeviceId,
  });
  return device ? getAudioDeviceKey(device) : 'audioinput:unknown';
};

const unmeasured = 'The voice is measured only by the native engine';

const report = (error: unknown) => {
  console.error('The native engine did not take a change of the voice', error);
};

export type EngineMonitoring = {
  open: () => Promise<void>;
  close: () => void;
  setLevel: (level: number) => void;
  setReverb: (level: number) => void;
  startLevelMeasure: () => Promise<void>;
  finishLevelMeasure: () => Promise<VoiceLevelMeasure>;
  keepLevel: (level: number) => void;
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

  const voiceLevels = createVoiceLevelStore();

  const showLevel = (voiceLevel: VoiceLevel) => {
    store.update((state) => {
      state.monitorLevel = voiceLevel.level;
      state.monitorBalance = voiceLevel.balance;
      state.monitorCalibrated = voiceLevel.calibrated;
    });
  };

  const sendLevel = (level: number) => {
    if (!store.get().calibrating) {
      bridge?.setMonitorLevel(level).catch(report);
    }
  };

  const keepLevel = (voiceLevel: VoiceLevel) => {
    showLevel(voiceLevel);
    voiceLevels.set(routeOf(store.get()), voiceLevel);
    sendLevel(voiceLevel.level);
  };

  const restoreLevel = () => {
    const voiceLevel = voiceLevels.find(routeOf(store.get()));
    showLevel(voiceLevel);
    if (isMonitoring(store.get())) {
      sendLevel(voiceLevel.level);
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
      const { monitorLevel, calibrating } = store.get();
      await voice.setMonitorLevel(calibrating ? 0 : monitorLevel);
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
  restoreLevel();
  store.subscribe(routeOf, restoreLevel);
  store.subscribe((state) => state.microphoneDeviceId, followRoute);
  store.subscribe((state) => state.outputCorrectionFrameCount, followRoute);
  store.subscribe(isBusy, followRoute);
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
      const { monitorBalance, monitorCalibrated } = store.get();
      keepLevel({
        balance: monitorBalance,
        level,
        calibrated: monitorCalibrated,
      });
    },
    setReverb: (level) => {
      store.update((state) => {
        state.monitorReverb = level;
      });
      bridge?.setMonitorReverb(level).catch(report);
    },
    startLevelMeasure: async () => {
      if (!bridge) {
        throw new Error(unmeasured);
      }
      await bridge.startVoiceLoudness();
    },
    finishLevelMeasure: async () => {
      if (!bridge) {
        throw new Error(unmeasured);
      }
      return measureVoiceLevel(await bridge.finishVoiceLoudness());
    },
    keepLevel: (level) => {
      keepLevel({ balance: level, level, calibrated: true });
    },
  };
};
