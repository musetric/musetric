import { oneLineScreen } from './mix/rowLayout.js';

export const songHeadAnchor = '--song-head';
export const songDetailsAnchor = '--song-details';
export const pictureAnchor = '--song-picture';
export const recordingLabelsAnchor = '--recording-labels';
export const lanesLabelsAnchor = '--lanes-labels';
export const chordsButtonAnchor = '--chords-button';

const pictureLeft = `anchor(${pictureAnchor} left)`;
const pictureRight = `anchor(${pictureAnchor} right)`;
const pictureMiddle = `anchor(${pictureAnchor} center)`;
const labelsBottom = `anchor(${lanesLabelsAnchor} bottom, anchor(${recordingLabelsAnchor} bottom))`;
const labelsRight = `max(anchor(${lanesLabelsAnchor} right, 0px), anchor(${recordingLabelsAnchor} right, 0px))`;

const narrowScreen = '@media (max-width: 599.95px)';
const shortScreen = '@media (max-height: 600px)';

const tightSx = {
  px: 1.5,
  '& .MuiAlert-icon': { mr: 1.5 },
  '& .MuiAlert-action': { pl: 0.5, mr: 0 },
};

export const noticePlace = {
  top: {
    xs: 'max(8px, env(safe-area-inset-top))',
    sm: 'max(44px, env(safe-area-inset-top))',
  },
  '&:not(:has([role="alert"]))': { display: 'none' },
  '& .MuiAlert-root': {
    [narrowScreen]: tightSx,
    [shortScreen]: {
      ...tightSx,
      py: 0,
      '& .MuiAlert-message': { py: 0.75 },
    },
  },
  '& .MuiAlertTitle-root': {
    [shortScreen]: {
      display: 'inline',
      mr: 0.5,
      typography: 'subtitle2',
      '&::after': { content: '"."' },
    },
  },
  '@supports (position-try-fallbacks: --under-labels)': {
    '&&': {
      positionAnchor: songHeadAnchor,
      positionTryFallbacks:
        '--under-labels, --beside-labels, --under-arrows, --over-the-picture',
      top: { xs: 'anchor(top)', sm: 'calc(anchor(bottom) + 8px)' },
      right: 'anchor(right)',
      bottom: `anchor(${songDetailsAnchor} bottom, calc(anchor(bottom) - 8px))`,
      left: 'anchor(left)',
      placeSelf: 'start center',
      maxWidth: 480,
      transform: 'none',
      [oneLineScreen]: { top: 'anchor(top)', maxWidth: 'none' },
    },
  },
  '@position-try --under-labels': {
    inset: `calc(${labelsBottom} + 4px) ${pictureRight} calc(${pictureMiddle} + 54px) ${pictureLeft}`,
  },
  '@position-try --beside-labels': {
    inset: `anchor(top) calc(anchor(${chordsButtonAnchor} left, ${pictureRight}) + 8px) calc(${pictureMiddle} + 26px) calc(${labelsRight} + 8px)`,
  },
  '@position-try --under-arrows': {
    inset: `max(calc(${pictureMiddle} + 2px), calc(anchor(${recordingLabelsAnchor} bottom) + 4px)) ${pictureRight} calc(anchor(${pictureAnchor} bottom) + 54px) ${pictureLeft}`,
  },
  '@position-try --over-the-picture': {
    inset: `calc(${labelsBottom} + 8px) ${pictureRight} 0 ${pictureLeft}`,
  },
};
