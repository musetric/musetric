import { Popover, Stack } from '@mui/material';
import { type FC } from 'react';
import { pickerPlacements } from '../pickerPlacement.js';
import { useProjectStore } from '../store.js';
import { volumeBarWidth } from './barParts.js';
import { MixSlider } from './MixSlider.js';
import { OwnVoiceRows } from './OwnVoiceRows.js';
import { oneLineScreen } from './rowLayout.js';
import { getTrackKey, tracks } from './trackVolume.js';

export const MixPopover: FC = () => {
  const mixAnchorEl = useProjectStore((state) => state.mixAnchorEl);
  const setMixAnchorEl = useProjectStore((state) => state.setMixAnchorEl);
  const pickerSide = useProjectStore((state) => state.pickerSide);

  return (
    <Popover
      open={mixAnchorEl !== undefined}
      anchorEl={mixAnchorEl}
      onClose={() => {
        setMixAnchorEl(undefined);
      }}
      {...pickerPlacements[pickerSide]}
    >
      <Stack
        sx={{
          width: (theme) => `calc(${volumeBarWidth}px + ${theme.spacing(8)})`,
          maxWidth: '100%',
          p: 4,
          gap: 4,
          [oneLineScreen]: { width: 'auto', gap: 1 },
        }}
      >
        {tracks.map((track) => (
          <MixSlider key={getTrackKey(track)} target={track} />
        ))}
        <OwnVoiceRows />
      </Stack>
    </Popover>
  );
};
