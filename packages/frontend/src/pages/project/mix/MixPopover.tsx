import { Popover, Stack } from '@mui/material';
import { isMonitoring } from '@musetric/engine';
import { type FC } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { pickerPlacements } from '../pickerPlacement.js';
import { useProjectStore } from '../store.js';
import { MixSlider } from './MixSlider.js';
import { MonitorSlider } from './MonitorSlider.js';
import { oneLineScreen } from './rowLayout.js';
import { getTrackKey, tracks } from './trackVolume.js';
import { volumeBarWidth } from './VolumeBar.js';

export const MixPopover: FC = () => {
  const mixAnchorEl = useProjectStore((state) => state.mixAnchorEl);
  const setMixAnchorEl = useProjectStore((state) => state.setMixAnchorEl);
  const pickerSide = useProjectStore((state) => state.pickerSide);
  const monitoring = useEngineStore(isMonitoring);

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
          boxSizing: 'content-box',
          width: volumeBarWidth,
          p: 4,
          gap: 4,
          [oneLineScreen]: { width: 'auto', gap: 1 },
        }}
      >
        {tracks.map((track) => (
          <MixSlider key={getTrackKey(track)} target={track} />
        ))}
        {monitoring && <MonitorSlider />}
      </Stack>
    </Popover>
  );
};
