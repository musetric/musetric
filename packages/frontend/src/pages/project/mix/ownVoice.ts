import { getOutputKind } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import {
  loadHeadphonesAnswer,
  saveHeadphonesAnswer,
} from './headphonesAnswer.js';

const mayPlayToSpeakers = () =>
  getOutputKind(engine.store.get()) === 'usb' && !loadHeadphonesAnswer();

const createOwnVoice = () => {
  let asking = false;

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
    if (mayPlayToSpeakers()) {
      useProjectStore.getState().setHeadphonesQuestionOpen(true);
      return;
    }
    await engine.monitoring.open();
  };

  return {
    open,
    confirmHeadphones: () => {
      saveHeadphonesAnswer();
      useProjectStore.getState().setHeadphonesQuestionOpen(false);
      void engine.monitoring.open();
    },
    setPercent: (percent: number) => {
      const { monitorPercent, microphoneAccess } = engine.store.get();
      const opens = monitorPercent === 0 && percent > 0;
      if (
        opens &&
        (microphoneAccess.status !== 'allowed' || mayPlayToSpeakers())
      ) {
        void open();
        return;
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
  };
};

export const ownVoice = createOwnVoice();
