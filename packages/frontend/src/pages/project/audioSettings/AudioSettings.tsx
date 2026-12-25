import { Divider } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { SideWindow } from '../../../components/window/SideWindow.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { AudioInputSelect } from './AudioInputSelect.js';
import { AudioOutputSelect } from './AudioOutputSelect.js';
import { AudioSettingsError } from './AudioSettingsError.js';
import { AudioSettingsLifecycle } from './AudioSettingsLifecycle.js';
import { CalibrationRows } from './CalibrationRows.js';
import { InputLevelMeter } from './InputLevelMeter.js';
import { MicrophoneAccessRow } from './MicrophoneAccessRow.js';
import { OwnVoiceCaption } from './OwnVoiceCaption.js';

export type AudioSettingsProps = {
  projectId: number;
};

export const AudioSettings: FC<AudioSettingsProps> = (props) => {
  const { projectId } = props;
  const { t } = useTranslation();
  const open = useProjectStore((state) => state.audioSettingsOpen);
  const setOpen = useProjectStore((state) => state.setAudioSettingsOpen);
  const access = useEngineStore((state) => state.microphoneAccess);

  return (
    <SideWindow
      open={open}
      contentWidth={324}
      title={t('pages.project.audioSettings.title')}
      onClose={() => setOpen(false)}
    >
      <AudioSettingsLifecycle>
        <AudioSettingsError />
        <AudioOutputSelect />
        <OwnVoiceCaption under='output' />
        {access.status === 'allowed' ? (
          <>
            <AudioInputSelect />
            <OwnVoiceCaption under='microphone' />
            <InputLevelMeter />
            <Divider />
            <CalibrationRows projectId={projectId} />
          </>
        ) : (
          <MicrophoneAccessRow access={access} />
        )}
      </AudioSettingsLifecycle>
    </SideWindow>
  );
};
