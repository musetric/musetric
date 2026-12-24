import { Stack, ToggleButton, Typography } from '@mui/material';
import { isRecording, type VoiceOctave } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playHaptic } from '../haptics.js';
import { OctaveHintText } from '../key/OctaveHintText.js';

export const VoiceOctaveToggle: FC = () => {
  const { t } = useTranslation();
  const recording = useEngineStore(isRecording);
  const voiceOctave = useEngineStore((state) => state.voiceOctave);
  const octaveHint = useEngineStore((state) => state.octaveHint);
  const unanswered = octaveHint?.notice === 'shifted' ? undefined : octaveHint;
  const options: { value: VoiceOctave; label: string }[] = [
    { value: -1, label: t('pages.project.player.controls.voiceOctaveLower') },
    { value: 0, label: t('pages.project.player.controls.voiceOctaveSame') },
    { value: 1, label: t('pages.project.player.controls.voiceOctaveHigher') },
  ];

  return (
    <Stack sx={{ gap: 2 }}>
      <Stack direction='row' sx={{ alignItems: 'baseline', gap: 2 }}>
        <Typography sx={{ fontSize: 15, fontWeight: 700 }}>
          {t('pages.project.player.controls.voiceOctave')}
        </Typography>
        <Typography
          role='status'
          sx={{
            fontSize: 12,
            color: unanswered ? '#b8e7fb' : 'text.secondary',
          }}
        >
          {unanswered ? (
            <OctaveHintText octave={unanswered.octave} singing={recording} />
          ) : (
            t('pages.project.player.controls.voiceOctaveCaption')
          )}
        </Typography>
      </Stack>
      <Stack
        direction='row'
        sx={{ gap: 1, p: 1, borderRadius: '10px', bgcolor: 'action.hover' }}
      >
        {options.map((option) => (
          <ToggleButton
            key={option.value}
            value={option.value}
            selected={option.value === voiceOctave}
            color={option.value === 0 ? 'standard' : 'primary'}
            sx={{
              flex: 1,
              height: 40,
              border: 0,
              borderRadius: 2,
              fontSize: 14,
              textTransform: 'none',
              '&.Mui-selected': { fontWeight: 700 },
              '@media (any-pointer: coarse)': { height: 44 },
            }}
            onClick={() => {
              if (option.value !== voiceOctave) {
                playHaptic('detent');
              }
              engine.voiceOctave.choose(option.value);
            }}
          >
            {option.label}
          </ToggleButton>
        ))}
      </Stack>
    </Stack>
  );
};
