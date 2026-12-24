import { useState } from 'react';
import { playHaptic } from '../haptics.js';
import {
  createVolumeStop,
  volumeFullPercent,
  type VolumeStop,
} from './volumeStop.js';

export type VolumeStopView = {
  stop: VolumeStop;
  hintCall: number | undefined;
  strikes: number;
};

export const useVolumeStop = (percent: number): VolumeStopView => {
  const [hintCall, setHintCall] = useState<number>();
  const [strikes, setStrikes] = useState(0);
  const [shownPercent, setShownPercent] = useState(percent);
  const [stop] = useState(() =>
    createVolumeStop({
      onPush: () => {
        playHaptic('detent');
        setStrikes((count) => count + 1);
      },
      onHint: setHintCall,
    }),
  );
  if (percent !== shownPercent) {
    setShownPercent(percent);
    if (percent === volumeFullPercent) {
      setStrikes(strikes + 1);
    }
  }
  return { stop, hintCall, strikes };
};
