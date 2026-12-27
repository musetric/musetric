import { type EngineOutputVolume } from '@musetric/engine';
import { useEffect, useState } from 'react';
import { engine } from '../../../engine/engine.js';

export const loudEnoughVolume = 1 / 3;

export type OutputVolumeControl = {
  outputVolume?: EngineOutputVolume;
  setVolume: (volume: number) => void;
};

export const useOutputVolume = (): OutputVolumeControl => {
  const [outputVolume, setOutputVolume] = useState<EngineOutputVolume>();

  useEffect(
    () => engine.calibration.subscribeOutputVolume(setOutputVolume),
    [],
  );

  const setVolume = (volume: number) => {
    setOutputVolume((current) => current && { ...current, volume });
    void engine.calibration.writeOutputVolume(volume);
  };

  return { outputVolume, setVolume };
};
