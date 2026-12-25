import { resolveAudioInputDevice } from '@musetric/audio/recording';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const useMicrophoneName = (): string => {
  const { t } = useTranslation();
  const input = useEngineStore((state) =>
    resolveAudioInputDevice(state.audioDevices, {
      explicitDeviceId: state.microphoneDeviceId,
    }),
  );
  return input?.label || t('pages.project.voiceCalibration.thisMicrophone');
};
