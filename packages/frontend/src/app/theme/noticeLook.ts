import {
  alertClasses,
  type AlertColor,
  type Components,
  type Theme,
} from '@mui/material';

export const noticeTints = {
  blue: '#90caf9',
  red: '#ff7b70',
  amber: '#ffb74d',
  green: '#81c784',
};

export const noticeSurface = '#3b3d42';

export const noticeEdge = 'inset 0 0 0 1px #ffffff14';

export const getSignSurface = (tint: string): string =>
  `color-mix(in srgb, ${tint} 20%, #2c2e32)`;

const alertTints: Record<AlertColor, string> = {
  info: noticeTints.blue,
  warning: noticeTints.amber,
  error: noticeTints.red,
  success: noticeTints.green,
};

export const noticeInWindow: Components<Theme>['MuiAlert'] = {
  styleOverrides: {
    root: (state) => {
      const tint = alertTints[state.ownerState.severity ?? 'success'];
      return {
        padding: 12,
        borderRadius: 18,
        color: '#fff',
        backgroundColor: noticeSurface,
        boxShadow: noticeEdge,
        [`& .${alertClasses.icon}`]: {
          display: 'grid',
          placeItems: 'center',
          flexShrink: 0,
          width: 36,
          height: 36,
          padding: 0,
          borderRadius: '50%',
          fontSize: 20,
          opacity: 1,
          color: tint,
          backgroundColor: getSignSurface(tint),
        },
      };
    },
    message: {
      alignSelf: 'center',
      padding: 0,
      fontSize: 14,
      lineHeight: '19px',
    },
  },
};
