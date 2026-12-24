import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded';
import KeyboardArrowUpRoundedIcon from '@mui/icons-material/KeyboardArrowUpRounded';
import { Button } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

const leastAsideSemitones = 0.8;

export type BackToVoiceButtonProps = {
  onClick: () => void;
};

export const BackToVoiceButton: FC<BackToVoiceButtonProps> = (props) => {
  const { onClick } = props;
  const { t } = useTranslation();
  const place = useEngineStore((state) => {
    const { asideSemitones, frozen, spectrogramView } = state;
    if (
      spectrogramView !== 'notes' ||
      frozen ||
      Math.abs(asideSemitones) < leastAsideSemitones
    ) {
      return undefined;
    }
    return asideSemitones > 0 ? 'below' : 'above';
  });
  const [lastPlace, setLastPlace] = useState(place);
  if (place !== undefined && place !== lastPlace) {
    setLastPlace(place);
  }
  const shown = place !== undefined;

  return (
    <Button
      size='small'
      color='inherit'
      startIcon={
        lastPlace === 'above' ? (
          <KeyboardArrowUpRoundedIcon />
        ) : (
          <KeyboardArrowDownRoundedIcon />
        )
      }
      onClick={onClick}
      sx={{
        borderRadius: 4,
        px: 2,
        textTransform: 'none',
        whiteSpace: 'nowrap',
        bgcolor: 'background.default',
        '&:hover': { bgcolor: 'background.default' },
        opacity: shown ? 1 : 0,
        visibility: shown ? 'visible' : 'hidden',
        transition: shown
          ? 'opacity 200ms linear'
          : 'opacity 200ms linear, visibility 0s linear 200ms',
      }}
    >
      {t('pages.project.spectrogram.backToVoice')}
    </Button>
  );
};
