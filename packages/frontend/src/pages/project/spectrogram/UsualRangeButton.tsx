import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded';
import { isFrequencyRangeByHand } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { PictureButton } from './PictureButton.js';

export const UsualRangeButton: FC = () => {
  const { t } = useTranslation();
  const shown = useEngineStore(isFrequencyRangeByHand);
  const notes = useEngineStore((state) => state.spectrogramView === 'notes');

  return (
    <PictureButton
      shown={shown}
      icon={<RestartAltRoundedIcon />}
      label={
        notes
          ? t('pages.project.spectrogram.autoSize')
          : t('pages.project.spectrum.parts.whole')
      }
      onClick={engine.view.chooseUsualFrequencyRange}
    />
  );
};
