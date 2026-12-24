import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded';
import KeyboardArrowUpRoundedIcon from '@mui/icons-material/KeyboardArrowUpRounded';
import { getAsideSemitones } from '@musetric/engine';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { PictureButton } from './PictureButton.js';

const leastAsideSemitones = 0.8;

export const BackToVoiceButton: FC = () => {
  const { t } = useTranslation();
  const place = useEngineStore((state) => {
    if (state.spectrogramView !== 'notes' || state.frozen) return undefined;
    const asideSemitones = getAsideSemitones(state);
    if (Math.abs(asideSemitones) < leastAsideSemitones) return undefined;
    return asideSemitones > 0 ? 'below' : 'above';
  });
  const [lastPlace, setLastPlace] = useState(place);
  if (place !== undefined && place !== lastPlace) {
    setLastPlace(place);
  }

  return (
    <PictureButton
      shown={place !== undefined}
      icon={
        lastPlace === 'above' ? (
          <KeyboardArrowUpRoundedIcon />
        ) : (
          <KeyboardArrowDownRoundedIcon />
        )
      }
      label={t('pages.project.spectrogram.backToVoice')}
      onClick={() => {
        engine.view.glideFromAside('press');
      }}
    />
  );
};
