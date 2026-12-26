import {
  classifyAudioOutputDevice,
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import {
  type CalibrationDevice,
  type CalibrationPlace,
  type CalibrationSpot,
  getCalibrationDevice,
  getCalibrationPlace,
  getCalibrationSpot,
} from './calibrationPlace.js';

export type CalibrationSetup = {
  device: CalibrationDevice;
  place: CalibrationPlace;
  spot: CalibrationSpot;
  outputLabel: string;
};

export const useCalibrationSetup = (): CalibrationSetup => {
  const { t } = useTranslation();
  const audioDevices = useEngineStore((state) => state.audioDevices);
  const outputDeviceId = useEngineStore((state) => state.audioOutputDeviceId);
  const microphoneDeviceId = useEngineStore(
    (state) => state.microphoneDeviceId,
  );
  const output = resolveAudioOutputDevice(audioDevices, {
    explicitDeviceId: outputDeviceId,
  });
  const input = resolveAudioInputDevice(audioDevices, {
    explicitDeviceId: microphoneDeviceId,
  });
  const kind = output ? classifyAudioOutputDevice(output) : 'unknown';
  const place = getCalibrationPlace(kind, output?.label ?? '');
  const device = getCalibrationDevice();
  return {
    device,
    place,
    spot: getCalibrationSpot(device, input?.label ?? ''),
    outputLabel: output?.label || t('pages.project.calibration.thisOutput'),
  };
};
