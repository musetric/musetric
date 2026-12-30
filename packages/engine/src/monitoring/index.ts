import { refuseMicrophone } from '../audioSession/access.js';
import {
  type EngineAudioSession,
  type NativePhone,
} from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineRouteRuns } from '../route/index.js';
import { isRecording } from '../state.js';
import {
  keepVoicePercent,
  loadVoicePercent,
  monitorLevelOf,
} from './headphones.js';
import { headphonesAreOn } from './keptAnswer.js';
import { type MonitoringBridge, type MonitoringChange } from './protocol.js';
import {
  keepMonitorReverb,
  loadMonitorReverb,
  type MonitorReverb,
} from './reverb.js';
import { findOutputRefusal, mayPlayToSpeakers } from './voiceRoute.js';
import {
  canHearVoice,
  isMonitoring,
  type MonitoringState,
  type MonitoringUnavailable,
} from './voiceState.js';

const isClicking = (state: EngineStoreState) =>
  state.calibrating || state.clickRound !== undefined;

const isBusy = (state: EngineStoreState) =>
  isRecording(state) || isClicking(state) || state.delayByHand;

const levelOf = (state: EngineStoreState) =>
  isClicking(state)
    ? 0
    : monitorLevelOf(state.voiceLevel.gainDb, state.monitorPercent);

const report = (error: unknown) => {
  console.error('The native engine did not take a change of the voice', error);
};

export type EngineMonitoring = {
  setPercent: (percent: number) => Promise<void>;
  rememberPercent: () => void;
  open: () => Promise<void>;
  close: () => void;
  setReverb: (reverb: MonitorReverb) => void;
  rememberReverb: () => void;
  toggleReverb: () => void;
};

export type CreateEngineMonitoringOptions = {
  store: Store<EngineStoreState>;
  audioSession: EngineAudioSession;
  route: Pick<EngineRouteRuns, 'onPairRestored'>;
  monitoring: MonitoringBridge | MonitoringUnavailable;
};

export const createEngineMonitoring = (
  options: CreateEngineMonitoringOptions,
): EngineMonitoring => {
  const { store, audioSession, monitoring: part } = options;
  const bridge = typeof part === 'string' ? undefined : part;
  let opening = 0;
  let answeredOpening = 0;
  let openedDeviceId: string | undefined = undefined;
  let openedCorrection: number | undefined = undefined;
  let routeRevision = 0;
  let refusedRevision: number | undefined = undefined;
  let early: MonitoringChange | undefined = undefined;
  let keptPercent = loadVoicePercent();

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

  const rememberPercent = () => {
    keptPercent = store.get().monitorPercent || keptPercent;
  };

  const endVoice = (monitoring: MonitoringState) => {
    rememberPercent();
    store.update((state) => {
      state.monitoring = monitoring;
      if (canHearVoice(state)) {
        state.monitorPercent = 0;
      }
    });
  };

  const sendLevel = () => {
    if (isMonitoring(store.get())) {
      bridge?.setMonitorLevel(levelOf(store.get())).catch(report);
    }
  };

  const tellAppLeft = () => {
    if (isMonitoring(store.get())) {
      bridge?.setAppLeft(document.hidden).catch(report);
    }
  };

  const isUnconfirmed = (state: EngineStoreState) =>
    bridge?.awaitsHeadphones() === true && mayPlayToSpeakers(state);

  const findAwaiting = (state: EngineStoreState) =>
    bridge?.awaitsHeadphones() === true ? findOutputRefusal(state) : undefined;

  const follow = (change: MonitoringChange) => {
    if (change.opening !== opening) {
      return;
    }
    const { monitoring } = store.get();
    if (answeredOpening !== opening) {
      early = change;
      return;
    }
    if (monitoring.status !== 'heard' && monitoring.status !== 'muted') {
      return;
    }
    if (change.type === 'monitoringLost') {
      console.error('The voice is lost:', change.reason);
      endVoice({ status: 'lost' });
      return;
    }
    if (change.muted) {
      const awaiting =
        change.muted.kind === 'left' ? findAwaiting(store.get()) : undefined;
      setMonitoring({ status: 'muted', refusal: awaiting ?? change.muted });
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

  const readCorrection = (state: EngineStoreState) =>
    findAwaiting(state) ? undefined : state.outputCorrectionFrameCount;

  const readOpening = (state: EngineStoreState): MonitoringState => {
    const refusal = findAwaiting(state);
    return refusal ? { status: 'muted', refusal } : { status: 'opening' };
  };

  const start = async (voice: MonitoringBridge) => {
    opening += 1;
    const mine = opening;
    const stale = () => mine !== opening;
    early = undefined;
    const state = store.get();
    const { microphoneDeviceId } = state;
    const correction = readCorrection(state);
    openedDeviceId = microphoneDeviceId;
    openedCorrection = correction;
    setMonitoring(readOpening(state));
    try {
      const phone = await preparePhone();
      if (stale()) {
        return;
      }
      await voice.setAppLeft(document.hidden);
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
      const answer = await voice.openMonitoring({
        deviceId: microphoneDeviceId,
        phone,
        opening: mine,
        outputCorrectionFrames: correction,
        usbHeadphones: !voice.awaitsHeadphones() || headphonesAreOn.load(),
      });
      if (stale()) {
        return;
      }
      answeredOpening = mine;
      if (answer.kind === 'refused') {
        if (answer.refusal.kind === 'failed') {
          console.error('The voice is refused:', answer.refusal.reason);
        }
        refusedRevision = routeRevision;
        endVoice({ status: 'refused', refusal: answer.refusal });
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
      if (refuseMicrophone(store, audioSession, error)) {
        endVoice({ status: 'off' });
        return;
      }
      console.error('The native engine did not open the voice', error);
      endVoice({
        status: 'refused',
        refusal: { kind: 'failed', reason: String(error) },
      });
    }
  };

  const openVoice = async () => {
    if (!bridge || (isMonitoring(store.get()) && canHearVoice(store.get()))) {
      return;
    }
    await start(bridge);
  };

  const meetRoute = () => {
    const state = store.get();
    const { monitoring } = state;
    if (!bridge || isMonitoring(state) || state.delayByHand) {
      return;
    }
    if (state.monitorPercent > 0 && isUnconfirmed(state)) {
      endVoice({ status: 'off' });
      return;
    }
    if (state.monitorPercent > 0 && findAwaiting(state)) {
      void start(bridge);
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
        routeRevision !== refusedRevision)
    ) {
      setMonitoring({ status: 'off' });
    }
    if (store.get().monitoring.status === 'off' && state.monitorPercent > 0) {
      void openVoice();
    }
  };

  const closeVoice = () => {
    opening += 1;
    early = undefined;
    const state = store.get();
    const standsRefused = !isMonitoring(state) && !canHearVoice(state);
    if (state.monitoring.status === 'off' || standsRefused) {
      return;
    }
    bridge?.closeMonitoring().catch(report);
    setMonitoring({ status: 'off' });
    meetRoute();
  };

  const putPercent = (percent: number) => {
    store.update((state) => {
      state.monitorPercent = percent;
    });
    keepVoicePercent(percent || keptPercent);
  };

  const setPercent = async (percent: number) => {
    const { monitorPercent } = store.get();
    putPercent(percent);
    if (percent === 0) {
      closeVoice();
      return;
    }
    if (monitorPercent === 0) {
      await openVoice();
    }
  };

  const followRoute = () => {
    const state = store.get();
    if (!isMonitoring(state) || isBusy(state)) {
      return;
    }
    const corrected =
      state.outputCorrectionFrameCount !== openedCorrection &&
      !findAwaiting(state);
    if (
      corrected ||
      state.microphoneDeviceId !== openedDeviceId ||
      isUnconfirmed(state)
    ) {
      closeVoice();
    }
  };

  const meetChangedRoute = () => {
    routeRevision += 1;
    followRoute();
    meetRoute();
  };

  const close = () => {
    rememberPercent();
    void setPercent(0);
  };

  const setReverb = (reverb: MonitorReverb) => {
    store.update((state) => {
      state.monitorReverb = reverb;
    });
    keepMonitorReverb(reverb);
    bridge?.setMonitorReverb(reverb).catch(report);
  };

  const rememberReverb = () => {
    store.update((state) => {
      const { percent, audiblePercent } = state.monitorReverb;
      state.monitorReverb.audiblePercent = percent || audiblePercent;
    });
  };

  if (bridge) {
    document.addEventListener('visibilitychange', tellAppLeft);
  }
  bridge?.listenMonitoring(follow);
  bridge?.listenEngineOpened(() => {
    if (isMonitoring(store.get())) {
      void start(bridge);
    }
  });
  store.update((state) => {
    state.monitorReverb = loadMonitorReverb();
  });
  store.subscribe(levelOf, sendLevel);
  store.subscribe((state) => state.microphoneDeviceId, followRoute);
  store.subscribe(isBusy, followRoute);
  store.subscribe(
    (state) => state.outputCorrectionFrameCount,
    meetChangedRoute,
  );
  options.route.onPairRestored(meetChangedRoute);
  store.subscribe((state) => state.delayByHand, meetRoute);
  meetRoute();

  return {
    setPercent,
    rememberPercent,
    open: async () => {
      rememberPercent();
      putPercent(keptPercent);
      await openVoice();
    },
    close,
    setReverb,
    rememberReverb,
    toggleReverb: () => {
      rememberReverb();
      const { monitorReverb } = store.get();
      const { percent, audiblePercent } = monitorReverb;
      setReverb({
        ...monitorReverb,
        percent: percent > 0 ? 0 : audiblePercent,
      });
    },
  };
};
