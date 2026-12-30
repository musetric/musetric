import { Stack } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { SheetWindow } from '../../../components/window/SheetWindow.js';
import { pickerPlacements } from '../pickerPlacement.js';
import { useProjectStore } from '../store.js';
import { volumeBarWidth } from './barParts.js';
import { MixSlider } from './MixSlider.js';
import { OwnVoiceRows } from './OwnVoiceRows.js';
import { oneLineScreen } from './rowLayout.js';
import { getTrackKey, tracks } from './trackVolume.js';

export const MixPicker: FC = () => {
  const { t } = useTranslation();
  const mixAnchorEl = useProjectStore((state) => state.mixAnchorEl);
  const setMixAnchorEl = useProjectStore((state) => state.setMixAnchorEl);
  const pickerSide = useProjectStore((state) => state.pickerSide);

  return (
    <SheetWindow
      title={t('pages.project.mix.title')}
      open={mixAnchorEl !== undefined}
      anchorEl={mixAnchorEl}
      placement={pickerPlacements[pickerSide]}
      contentWidth={volumeBarWidth}
      onClose={() => {
        setMixAnchorEl(undefined);
      }}
    >
      <Stack sx={{ gap: 4, [oneLineScreen]: { gap: 1 } }}>
        {tracks.map((track) => (
          <MixSlider key={getTrackKey(track)} target={track} />
        ))}
        <OwnVoiceRows />
      </Stack>
    </SheetWindow>
  );
};
