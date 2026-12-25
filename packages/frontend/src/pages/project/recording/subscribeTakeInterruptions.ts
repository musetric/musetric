import { isPlaying, isRecording } from '@musetric/engine';
import { subscribeSystemBack } from '../../../app/systemBack.js';
import { engine } from '../../../engine/engine.js';
import { getCalibrationDevice } from '../calibration/calibrationTexts.js';
import { useProjectStore } from '../store.js';

export const subscribeTakeInterruptions = (): (() => void) => {
  const {
    setTakeEndedInBackground,
    setMovedTake,
    setCorrectedTake,
    setQuietTakeWords,
  } = useProjectStore.getState();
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
  const unsubscribeStart = engine.store.subscribe(
    (state) => isPlaying(state) || isRecording(state),
    (started) => {
      if (started) {
        setTakeEndedInBackground(false);
        setMovedTake(undefined);
      }
    },
  );
  const unsubscribeRecording = engine.store.subscribe(
    isRecording,
    (recording) => {
      if (recording) {
        setCorrectedTake(undefined);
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
    unsubscribeStart();
    unsubscribeRecording();
    unsubscribeBack();
  };
};
