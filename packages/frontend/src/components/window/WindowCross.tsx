import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

const crossSize = 44;

export type WindowCrossProps = {
  onClose: () => void;
};

export const WindowCross: FC<WindowCrossProps> = (props) => {
  const { onClose } = props;
  const { t } = useTranslation();

  return (
    <IconButton
      aria-label={t('common.window.close')}
      onClick={onClose}
      sx={{ width: crossSize, height: crossSize, alignSelf: 'flex-start' }}
    >
      <CloseRoundedIcon />
    </IconButton>
  );
};
