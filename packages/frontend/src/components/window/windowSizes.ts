export const windowEdge = 12;

export const windowCross = { size: 36, corner: 4 };

export const windowHead = windowCross.corner + windowCross.size;

export const heightAroundContent = windowHead + windowEdge;

export const sheetMaxHeight =
  'calc(var(--visible-height, 100dvh) - env(safe-area-inset-top) - 8px)';

const bottomInset =
  'max(0px, env(safe-area-inset-bottom) - (100lvh - var(--visible-height, 100lvh)))';

export const sheetBottomPadding = `max(${windowEdge}px, ${bottomInset})`;

export const sheetSides = {
  left: 'env(safe-area-inset-left)',
  right: 'env(safe-area-inset-right)',
};

export const dialogSides = { pl: sheetSides.left, pr: sheetSides.right };

export const dialogInsets = {
  ...dialogSides,
  pt: 'env(safe-area-inset-top)',
  pb: bottomInset,
};
