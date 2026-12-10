import VolumeOffRoundedIcon from '@mui/icons-material/VolumeOffRounded';
import VolumeUpRoundedIcon from '@mui/icons-material/VolumeUpRounded';
import { IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playHaptic } from '../haptics.js';
import { TrackLabel } from '../waveform/TrackLabel.js';
import { useTrackName } from '../waveform/trackName.js';
import { MixBar } from './MixBar.js';
import {
  rememberTrackVolume,
  setTrackVolume,
  toggleTrackMute,
  type TrackVolumeTarget,
  useTrackVolume,
  volumeFullPercent,
} from './trackVolume.js';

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
  const muted = trackVolume === 0;

  return (
    <MixBar
      heading={<TrackLabel {...target} variant='inline' />}
      action={
        <IconButton
          size='small'
          disabled={realtimeFailed}
          color={muted ? 'primary' : 'default'}
          aria-label={
            muted ? t('pages.project.mix.unmute') : t('pages.project.mix.mute')
          }
          onClick={() => {
            playHaptic('detent');
            toggleTrackMute(target);
          }}
        >
          {muted ? (
            <VolumeOffRoundedIcon fontSize='small' />
          ) : (
            <VolumeUpRoundedIcon fontSize='small' />
          )}
        </IconButton>
      }
      label={t('pages.project.mix.trackVolume', { name })}
      percent={Math.round(trackVolume * volumeFullPercent)}
      mostPercent={volumeFullPercent}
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
