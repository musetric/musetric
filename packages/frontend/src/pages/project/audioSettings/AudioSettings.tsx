import { Box, Divider, Drawer, Stack, useMediaQuery } from '@mui/material';
import { type FC } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { AudioInputSelect } from './AudioInputSelect.js';
import { AudioOutputSelect } from './AudioOutputSelect.js';
import { AudioSettingsError } from './AudioSettingsError.js';
import { AudioSettingsHeader } from './AudioSettingsHeader.js';
import { AudioSettingsLifecycle } from './AudioSettingsLifecycle.js';
import { InputLevelMeter } from './InputLevelMeter.js';
import { MicrophoneAccessRow } from './MicrophoneAccessRow.js';
import { OwnVoiceCaption } from './OwnVoiceCaption.js';
import { TimingRow } from './TimingRow.js';
import { VoiceLevelRow } from './VoiceLevelRow.js';

export type AudioSettingsProps = {
  projectId: number;
};

export const AudioSettings: FC<AudioSettingsProps> = (props) => {
  const { projectId } = props;
  const isDesktop = useMediaQuery((theme) => theme.breakpoints.up('sm'));
  const open = useProjectStore((state) => state.audioSettingsOpen);
  const setOpen = useProjectStore((state) => state.setAudioSettingsOpen);
  const access = useEngineStore((state) => state.microphoneAccess);

  return (
    <Drawer
      anchor={isDesktop ? 'right' : 'bottom'}
      open={open}
      onClose={() => setOpen(false)}
    >
      <AudioSettingsLifecycle>
        <Box
          role='presentation'
          sx={
            isDesktop
              ? { width: 340, p: 2 }
              : {
                  width: '100%',
                  maxWidth: 460,
                  mx: 'auto',
                  boxSizing: 'border-box',
                  p: 4,
                  pb: 'max(18px, env(safe-area-inset-bottom))',
                }
          }
        >
          <Stack sx={{ gap: 4 }}>
            <AudioSettingsHeader />
            <AudioSettingsError />
            <AudioOutputSelect />
            <OwnVoiceCaption under='output' />
            {access.status === 'allowed' ? (
              <>
                <AudioInputSelect />
                <OwnVoiceCaption under='microphone' />
                <InputLevelMeter />
                <VoiceLevelRow projectId={projectId} />
                <Divider />
                <TimingRow />
              </>
            ) : (
              <MicrophoneAccessRow access={access} />
            )}
          </Stack>
        </Box>
      </AudioSettingsLifecycle>
    </Drawer>
  );
};
