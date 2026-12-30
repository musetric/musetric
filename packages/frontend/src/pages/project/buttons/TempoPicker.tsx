import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { SheetWindow } from '../../../components/window/SheetWindow.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { pickerPlacements } from '../pickerPlacement.js';
import { useProjectStore } from '../store.js';
import { ScaleReset } from './ScaleReset.js';
import { TempoPickerContent } from './TempoPickerContent.js';

export const TempoPicker: FC = () => {
  const { t } = useTranslation();
  const tempoAnchorEl = useProjectStore((state) => state.tempoAnchorEl);
  const setTempoAnchorEl = useProjectStore((state) => state.setTempoAnchorEl);
  const pickerSide = useProjectStore((state) => state.pickerSide);
  const original = useEngineStore((state) => state.tempoRatio === 1);

  return (
    <SheetWindow
      title={t('pages.project.player.controls.tempoTitle')}
      action={
        <ScaleReset
          original={original}
          onReset={() => {
            engine.player.setTempoRatio(1);
          }}
        />
      }
      open={tempoAnchorEl !== undefined}
      anchorEl={tempoAnchorEl}
      placement={pickerPlacements[pickerSide]}
      contentWidth={348}
      onClose={() => {
        setTempoAnchorEl(undefined);
      }}
    >
      <TempoPickerContent />
    </SheetWindow>
  );
};
