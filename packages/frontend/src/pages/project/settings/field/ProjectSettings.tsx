import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { SideWindow } from '../../../../components/window/SideWindow.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { useProjectStore } from '../../store.js';
import { FourierModeField } from './FourierModeField.js';
import { MaxFrequencyField } from './MaxFrequencyField.js';
import { MinDecibelField } from './MinDecibelField.js';
import { MinFrequencyField } from './MinFrequencyField.js';
import { PlayheadRatioField } from './PlayheadRatioField.js';
import { VisibleTimeField } from './VisibleTimeField.js';
import { WindowNameField } from './WindowNameField.js';
import { WindowSizeField } from './WindowSizeField.js';
import { ZeroPaddingFactorField } from './ZeroPaddingFactorField.js';

export const ProjectSettings: FC = () => {
  const { t } = useTranslation();
  const open = useProjectStore((state) => state.spectrogramSettingsOpen);
  const setOpen = useProjectStore((state) => state.setSpectrogramSettingsOpen);
  const spectrum = useEngineStore(
    (state) => state.spectrogramView === 'spectrum',
  );

  return (
    <SideWindow
      open={open}
      contentWidth={264}
      sheetHeight='60dvh'
      title={t('pages.project.settings.title')}
      onClose={() => setOpen(false)}
    >
      <FourierModeField />
      <WindowNameField />
      <WindowSizeField />
      {spectrum && (
        <>
          <MinFrequencyField />
          <MaxFrequencyField />
        </>
      )}
      <MinDecibelField />
      <VisibleTimeField />
      <PlayheadRatioField />
      <ZeroPaddingFactorField />
    </SideWindow>
  );
};
