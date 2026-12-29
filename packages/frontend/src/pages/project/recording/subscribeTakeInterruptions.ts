import { isRecording } from '@musetric/engine';
import { subscribeSystemBack } from '../../../app/systemBack.js';
import { engine } from '../../../engine/engine.js';
import { getCalibrationDevice } from '../calibration/calibrationPlace.js';
import { useProjectStore } from '../store.js';

export const subscribeTakeInterruptions = (): (() => void) => {
  const { setTakeEndedInBackground, setQuietTakeWords } =
    useProjectStore.getState();
  const stopWhenHidden = () => {
    if (
      document.hidden &&
      isRecording(engine.store.get()) &&
      getCalibrationDevice() !== 'computer'
    ) {
      setTakeEndedInBackground(true);
      void engine.player.stop();
    }
  };
  document.addEventListener('visibilitychange', stopWhenHidden);
  const unsubscribeRecording = engine.store.subscribe(
    isRecording,
    (recording) => {
      if (recording) {
        setTakeEndedInBackground(false);
        setQuietTakeWords([]);
      }
    },
  );
  const unsubscribeBack = subscribeSystemBack((event) => {
    if (isRecording(engine.store.get())) {
      event.preventDefault();
      void engine.player.stop();
    }
  });
  return () => {
    document.removeEventListener('visibilitychange', stopWhenHidden);
    unsubscribeRecording();
    unsubscribeBack();
  };
};
