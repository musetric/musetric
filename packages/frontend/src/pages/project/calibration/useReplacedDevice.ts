import { useState } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type TimingScene } from './picture/timingStory.js';
import { type ReplacedDevice } from './timingWords.js';

type LaidOn = { pairKey?: string; outputLabel: string };

export const useReplacedDevice = (
  scene: TimingScene,
  outputLabel: string,
): ReplacedDevice | undefined => {
  const pairKey = useEngineStore((state) => state.latencyDevicePairKey);
  const [laidOn, setLaidOn] = useState<LaidOn>();
  if (scene === 'laid' && laidOn?.pairKey !== pairKey) {
    setLaidOn({ pairKey, outputLabel });
  }
  if (scene !== 'ask' || !laidOn || laidOn.pairKey === pairKey) {
    return undefined;
  }
  return laidOn.outputLabel === outputLabel ? 'microphone' : 'output';
};
