import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { TrackLabel } from '../waveform/TrackLabel.js';
import { useTrackName } from '../waveform/trackName.js';
import { MixBar } from './MixBar.js';
import { MuteButton } from './MuteButton.js';
import {
  rememberTrackVolume,
  setTrackVolume,
  toggleTrackMute,
  type TrackVolumeTarget,
  useTrackVolume,
} from './trackVolume.js';
import { volumeFullPercent } from './volumeStop.js';

export type MixSliderProps = {
  target: TrackVolumeTarget;
};

export const MixSlider: FC<MixSliderProps> = (props) => {
  const { target } = props;
  const { t } = useTranslation();
  const name = useTrackName(target);
  const trackVolume = useTrackVolume(target);
  const realtimeFailed = useEngineStore(
    (state) => state.statuses.realtime === 'error',
  );

  return (
    <MixBar
      heading={<TrackLabel {...target} variant='inline' />}
      action={
        <MuteButton
          muted={trackVolume === 0}
          disabled={realtimeFailed}
          onClick={() => {
            toggleTrackMute(target);
          }}
        />
      }
      label={t('pages.project.mix.trackVolume', { name })}
      percent={Math.round(trackVolume * volumeFullPercent)}
      disabled={realtimeFailed}
      onPress={() => {
        rememberTrackVolume(target);
      }}
      onChange={(percent) => {
        setTrackVolume(target, percent / volumeFullPercent);
      }}
    />
  );
};
