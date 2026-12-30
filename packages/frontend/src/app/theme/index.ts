import { createTheme } from '@mui/material';
import { windowEdge } from '../../components/window/windowSizes.js';
import { keepTooltipFromFocusGivenBack } from './focusGivenBack.js';
import { noNumberInputSpin } from './noNumberInputSpin.js';
import { noticeInWindow } from './noticeLook.js';
import { defaultPalette } from './palettes/default.js';
import { neutralButton, neutralPalette } from './palettes/neutral.js';
import { themeScrollbar } from './scrollbar.js';
import { themeTypography } from './typography.js';

const latestOverEarlier = 1300;

export const appTheme = createTheme({
  spacing: 4,
  zIndex: {
    drawer: latestOverEarlier,
    modal: latestOverEarlier,
    snackbar: latestOverEarlier,
  },
  palette: {
    mode: 'dark',
    neutral: neutralPalette,
    default: defaultPalette,
    secondary: {
      main: '#d6b85a',
    },
  },
  typography: themeTypography,
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        ...themeScrollbar,
        body: {
          fontFamily: themeTypography.fontFamily,
        },
        ...noNumberInputSpin,
      },
    },
    MuiButtonBase: {
      defaultProps: {
        onFocus: keepTooltipFromFocusGivenBack,
      },
    },
    MuiButton: {
      variants: [...neutralButton],
      defaultProps: {
        color: 'default',
      },
      styleOverrides: {
        root: (state) => {
          const { theme } = state;
          return {
            ...theme.typography.body1,
            textTransform: 'none',
          };
        },
        startIcon: (state) => {
          const { theme } = state;
          return {
            marginRight: theme.spacing(1),
          };
        },
        endIcon: (state) => {
          const { theme } = state;
          return {
            marginLeft: theme.spacing(1),
          };
        },
      },
    },
    MuiIconButton: {
      defaultProps: {
        color: 'default',
      },
    },
    MuiSlider: {
      defaultProps: {
        color: 'default',
      },
      styleOverrides: {
        root: {
          boxSizing: 'border-box',
        },
        thumb: {
          '&::before, &::after': {
            height: 20,
            width: 20,
          },
        },
      },
    },
    MuiTextField: {
      defaultProps: {
        autoComplete: 'off',
      },
    },
    MuiInputBase: {
      defaultProps: {
        inputProps: { autoComplete: 'off' },
      },
    },
    MuiDrawer: {
      styleOverrides: {
        paper: {
          variants: [
            {
              props: { anchor: 'bottom' },
              style: { bottom: 'var(--keyboard-inset, 0px)' },
            },
          ],
        },
      },
    },
    MuiAlert: noticeInWindow,
    MuiTooltip: {
      defaultProps: {
        disableInteractive: true,
      },
    },
    MuiDialogContent: {
      styleOverrides: { root: { padding: `8px ${windowEdge}px` } },
    },
    MuiDialogActions: {
      styleOverrides: {
        root: { padding: `8px ${windowEdge}px ${windowEdge}px` },
      },
    },
  },
});
