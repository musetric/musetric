import { Button } from '@mui/material';
import { type FC, type ReactNode } from 'react';

export type PictureButtonProps = {
  shown: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
};

export const PictureButton: FC<PictureButtonProps> = (props) => {
  const { shown, icon, label, onClick } = props;

  return (
    <Button
      size='small'
      color='inherit'
      startIcon={icon}
      onClick={onClick}
      sx={{
        borderRadius: 4,
        px: 2,
        textTransform: 'none',
        whiteSpace: 'nowrap',
        pointerEvents: 'auto',
        bgcolor: 'background.default',
        '&:hover': { bgcolor: 'background.default' },
        opacity: shown ? 1 : 0,
        visibility: shown ? 'inherit' : 'hidden',
        transition: shown
          ? 'opacity 200ms linear'
          : 'opacity 200ms linear, visibility 0s linear 200ms',
        '@media (any-pointer: coarse)': {
          '&::after': {
            content: '""',
            position: 'absolute',
            inset: '-8px 0',
          },
        },
      }}
    >
      {label}
    </Button>
  );
};
