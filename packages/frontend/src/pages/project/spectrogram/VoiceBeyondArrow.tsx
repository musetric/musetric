import ArrowDownwardRoundedIcon from '@mui/icons-material/ArrowDownwardRounded';
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded';
import { Box } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export type VoiceBeyondArrowProps = {
  top: number;
  bottom: number;
};

export const VoiceBeyondArrow: FC<VoiceBeyondArrowProps> = (props) => {
  const { top, bottom } = props;
  const { t } = useTranslation();
  const beyond = useEngineStore((state) => state.voiceBeyond);
  if (!beyond) return undefined;
  const above = beyond === 'above';
  const Icon = above ? ArrowUpwardRoundedIcon : ArrowDownwardRoundedIcon;

  return (
    <Box
      role='img'
      aria-label={
        above
          ? t('pages.project.spectrogram.voiceAbove')
          : t('pages.project.spectrogram.voiceBelow')
      }
      sx={{
        position: 'absolute',
        left: 7,
        ...(above ? { top } : { bottom }),
        width: 24,
        height: 24,
        display: 'grid',
        placeItems: 'center',
        borderRadius: '50%',
        bgcolor: 'background.default',
        color: 'warning.main',
      }}
    >
      <Icon sx={{ fontSize: 16 }} />
    </Box>
  );
};
