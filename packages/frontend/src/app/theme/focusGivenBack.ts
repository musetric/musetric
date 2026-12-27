import { modalClasses } from '@mui/material';
import { type FocusEvent } from 'react';

export const keepTooltipFromFocusGivenBack = (event: FocusEvent): void => {
  const closedWindow = event.relatedTarget?.closest(`.${modalClasses.root}`);
  if (closedWindow && !closedWindow.contains(event.currentTarget)) {
    event.stopPropagation();
  }
};
