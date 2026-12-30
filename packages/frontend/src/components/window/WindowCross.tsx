import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { windowCross } from './windowSizes.js';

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
      sx={{
        width: windowCross.size,
        height: windowCross.size,
        p: 0,
        alignSelf: 'flex-start',
        '@media (any-pointer: coarse)': {
          '&::after': { content: '""', position: 'absolute', inset: '-4px' },
        },
      }}
    >
      <CloseRoundedIcon />
    </IconButton>
  );
};
