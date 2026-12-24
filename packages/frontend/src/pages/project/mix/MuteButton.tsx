import VolumeOffRoundedIcon from '@mui/icons-material/VolumeOffRounded';
import VolumeUpRoundedIcon from '@mui/icons-material/VolumeUpRounded';
import { IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

export type MuteButtonProps = {
  muted: boolean;
  disabled?: boolean;
  onClick: () => void;
};

export const MuteButton: FC<MuteButtonProps> = (props) => {
  const { muted, disabled, onClick } = props;
  const { t } = useTranslation();

  return (
    <IconButton
      size='small'
      disabled={disabled}
      color={muted ? 'primary' : 'default'}
      aria-label={
        muted ? t('pages.project.mix.unmute') : t('pages.project.mix.mute')
      }
      onClick={onClick}
    >
      {muted ? (
        <VolumeOffRoundedIcon fontSize='small' />
      ) : (
        <VolumeUpRoundedIcon fontSize='small' />
      )}
    </IconButton>
  );
};
