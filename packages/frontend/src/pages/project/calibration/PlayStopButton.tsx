import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

export type PlayStopButtonProps = {
  playing: boolean;
  onPress: () => void;
};

export const PlayStopButton: FC<PlayStopButtonProps> = (props) => {
  const { playing, onPress } = props;
  const { t } = useTranslation();
  return (
    <IconButton
      aria-label={
        playing
          ? t('pages.project.player.controls.stop')
          : t('pages.project.player.controls.play')
      }
      onClick={onPress}
      sx={{ width: 40, height: 40, ml: 'auto', bgcolor: 'action.selected' }}
    >
      {playing ? <StopRoundedIcon /> : <PlayArrowRoundedIcon />}
    </IconButton>
  );
};
