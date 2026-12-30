import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { SheetWindow } from '../../../components/window/SheetWindow.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { pickerPlacements } from '../pickerPlacement.js';
import { useProjectStore } from '../store.js';
import { ScaleReset } from './ScaleReset.js';
import { TransposePickerContent } from './TransposePickerContent.js';

export const TransposePicker: FC = () => {
  const { t } = useTranslation();
  const transposeAnchorEl = useProjectStore((state) => state.transposeAnchorEl);
  const setTransposeAnchorEl = useProjectStore(
    (state) => state.setTransposeAnchorEl,
  );
  const pickerSide = useProjectStore((state) => state.pickerSide);
  const original = useEngineStore(
    (state) => state.transposeSemitones === 0 && state.voiceOctave === 0,
  );

  return (
    <SheetWindow
      title={t('pages.project.player.controls.transposeTitle')}
      caption={t('pages.project.player.controls.transposeCaption')}
      action={
        <ScaleReset
          original={original}
          onReset={() => {
            engine.player.setTransposeSemitones(0);
            engine.voiceOctave.choose(0);
          }}
        />
      }
      open={transposeAnchorEl !== undefined}
      anchorEl={transposeAnchorEl}
      placement={pickerPlacements[pickerSide]}
      contentWidth={348}
      onClose={() => {
        setTransposeAnchorEl(undefined);
      }}
    >
      <TransposePickerContent />
    </SheetWindow>
  );
};
