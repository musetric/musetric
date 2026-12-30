import { headphonesAreOn, mayPlayToSpeakers } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { useOwnVoiceKnown } from './ownVoiceKnown.js';

const createOwnVoice = () => {
  let asking = false;

  const turnOn = () => {
    useOwnVoiceKnown.getState().setKnown();
    void engine.monitoring.open();
  };

  const open = async () => {
    if (asking) {
      return;
    }
    asking = true;
    const allowed = await engine.microphoneAccess.use();
    asking = false;
    if (!allowed) {
      return;
    }
    if (mayPlayToSpeakers(engine.store.get())) {
      useProjectStore.getState().setHeadphonesQuestionOpen(true);
      return;
    }
    turnOn();
  };

  return {
    open,
    confirmHeadphones: () => {
      headphonesAreOn.save();
      useProjectStore.getState().setHeadphonesQuestionOpen(false);
      turnOn();
    },
    setPercent: (percent: number) => {
      const { monitorPercent, microphoneAccess } = engine.store.get();
      const opens = monitorPercent === 0 && percent > 0;
      if (
        opens &&
        (microphoneAccess.status !== 'allowed' ||
          mayPlayToSpeakers(engine.store.get()))
      ) {
        void open();
        return;
      }
      if (opens) {
        useOwnVoiceKnown.getState().setKnown();
      }
      void engine.monitoring.setPercent(percent);
    },
    toggle: () => {
      if (engine.store.get().monitorPercent > 0) {
        engine.monitoring.close();
        return;
      }
      void open();
    },
    openMix: () => {
      const { mixButtonEl, setMixAnchorEl } = useProjectStore.getState();
      setMixAnchorEl(mixButtonEl);
      if (engine.store.get().monitorPercent === 0) {
        void open();
      }
    },
  };
};

export const ownVoice = createOwnVoice();
