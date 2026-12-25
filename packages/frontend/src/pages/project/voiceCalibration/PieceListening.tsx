import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import {
  Box,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { isPlaying } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type VoiceListening } from './mixPiece.js';

export type PieceListeningProps = {
  listening: VoiceListening;
  onListen: (listening: VoiceListening | undefined) => void;
};

export const PieceListening: FC<PieceListeningProps> = (props) => {
  const { listening, onListen } = props;
  const { t } = useTranslation();
  const heard = useEngineStore(isPlaying) ? listening : undefined;
  const ways: { value: VoiceListening; label: string }[] = [
    { value: 'both', label: t('pages.project.voiceCalibration.listen.both') },
    { value: 'you', label: t('pages.project.voiceCalibration.listen.you') },
    {
      value: 'singer',
      label: t('pages.project.voiceCalibration.listen.singer'),
    },
  ];

  return (
    <Box sx={{ width: '100%' }}>
      <Typography sx={{ mb: 1.5, fontSize: 13, color: 'text.secondary' }}>
        {t('pages.project.voiceCalibration.listen.title')}
      </Typography>
      <ToggleButtonGroup
        exclusive
        fullWidth
        aria-label={t('pages.project.voiceCalibration.listen.title')}
        value={heard ?? ''}
        onChange={(_, value: VoiceListening | null) => {
          onListen(value ?? undefined);
        }}
      >
        {ways.map((way) => (
          <ToggleButton
            key={way.value}
            value={way.value}
            sx={{
              height: 40,
              p: 0,
              gap: 1,
              color: 'text.primary',
              textTransform: 'none',
              '& .MuiSvgIcon-root': { fontSize: 18, color: 'text.secondary' },
            }}
          >
            {way.value === heard ? (
              <StopRoundedIcon />
            ) : (
              <PlayArrowRoundedIcon />
            )}
            {way.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
};
