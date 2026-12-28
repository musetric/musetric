import { isPlaying, isRecording } from '@musetric/engine';
import { subscribeSystemBack } from '../../../app/systemBack.js';
import { engine } from '../../../engine/engine.js';
import { getCalibrationDevice } from '../calibration/calibrationPlace.js';
import { useProjectStore } from '../store.js';
import { passingWords } from './afterTake/takeWord.js';

export const subscribeTakeInterruptions = (): (() => void) => {
  const { setTakeEndedInBackground, setDoneWork, setQuietTakeWords } =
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
  const unsubscribeStart = engine.store.subscribe(
    (state) => isPlaying(state) || isRecording(state),
    (started) => {
      if (started) {
        setTakeEndedInBackground(false);
        setDoneWork(undefined);
        const { quietTakeWords } = useProjectStore.getState();
        setQuietTakeWords([...quietTakeWords, ...passingWords]);
      }
    },
  );
  const unsubscribeRecording = engine.store.subscribe(
    isRecording,
    (recording) => {
      if (recording) {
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
