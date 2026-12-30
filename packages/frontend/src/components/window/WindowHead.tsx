import { Stack, Typography } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { WindowCross } from './WindowCross.js';
import { windowCross, windowEdge } from './windowSizes.js';

export type WindowHeadProps = {
  title: string;
  caption?: ReactNode;
  action?: ReactNode;
  onTitlePress?: () => void;
  onClose: () => void;
};

export const WindowHead: FC<WindowHeadProps> = (props) => {
  const { title, caption, action, onTitlePress, onClose } = props;

  return (
    <Stack
      direction='row'
      sx={{
        flexShrink: 0,
        alignItems: 'center',
        gap: 1,
        pt: `${windowCross.corner}px`,
        pr: `${windowCross.corner}px`,
        pl: `${windowEdge}px`,
      }}
    >
      <Stack
        direction='row'
        sx={{
          flexGrow: 1,
          minWidth: 0,
          alignItems: 'baseline',
          columnGap: 2,
        }}
      >
        <Typography
          component='h2'
          onClick={onTitlePress}
          sx={{
            fontSize: 15,
            fontWeight: 700,
            ...(onTitlePress && {
              userSelect: 'none',
              touchAction: 'manipulation',
            }),
          }}
        >
          {title}
        </Typography>
        {caption !== undefined && (
          <Typography
            noWrap
            sx={{ flex: '1 1 0', fontSize: 12, color: 'text.secondary' }}
          >
            {caption}
          </Typography>
        )}
      </Stack>
      {action}
      <WindowCross onClose={onClose} />
    </Stack>
  );
};
