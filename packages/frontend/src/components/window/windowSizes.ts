export const windowHeight = { head: 48, above: 4, below: 16 };

export const heightAroundContent =
  windowHeight.head + windowHeight.above + windowHeight.below;

export const sheetMaxHeight =
  'calc(var(--visible-height, 100dvh) - env(safe-area-inset-top) - 8px)';

export const sheetBottomPadding =
  'max(18px, calc(env(safe-area-inset-bottom) - (100lvh - var(--visible-height, 100lvh))))';
