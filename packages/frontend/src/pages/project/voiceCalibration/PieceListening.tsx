import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { IconButton, ToggleButton, ToggleButtonGroup } from '@mui/material';
import { isPlaying } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type VoiceListening } from './voiceCalibration.js';

export type PieceListeningProps = {
  listening: VoiceListening;
  onListen: (listening: VoiceListening) => void;
};

export const PieceListening: FC<PieceListeningProps> = (props) => {
  const { listening, onListen } = props;
  const { t } = useTranslation();
  const playing = useEngineStore(isPlaying);
  const ways: { value: VoiceListening; label: string }[] = [
    { value: 'both', label: t('pages.project.voiceCalibration.listen.both') },
    { value: 'you', label: t('pages.project.voiceCalibration.listen.you') },
    {
      value: 'singer',
      label: t('pages.project.voiceCalibration.listen.singer'),
    },
  ];

  return (
    <>
      <IconButton
        size='small'
        aria-label={
          playing
            ? t('pages.project.voiceCalibration.listen.stop')
            : t('pages.project.voiceCalibration.listen.play')
        }
        onClick={() => {
          if (playing) {
            void engine.player.stop();
          } else {
            onListen(listening);
          }
        }}
        sx={{
          bgcolor: 'primary.main',
          color: 'primary.contrastText',
          '&:hover': { bgcolor: 'primary.dark' },
        }}
      >
        {playing ? (
          <StopRoundedIcon fontSize='small' />
        ) : (
          <PlayArrowRoundedIcon fontSize='small' />
        )}
      </IconButton>
      <ToggleButtonGroup
        exclusive
        fullWidth
        size='small'
        value={listening}
        onChange={(_, value: VoiceListening | null) => {
          onListen(value ?? listening);
        }}
      >
        {ways.map((way) => (
          <ToggleButton
            key={way.value}
            value={way.value}
            sx={{ height: 32, py: 0, textTransform: 'none' }}
          >
            {way.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </>
  );
};
