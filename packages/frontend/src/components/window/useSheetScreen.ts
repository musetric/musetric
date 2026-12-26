import { useMediaQuery } from '@mui/material';
import { useState } from 'react';

export const useSheetScreen = (open: boolean): boolean => {
  const small = !useMediaQuery(
    (theme) => `${theme.breakpoints.up('sm')} and (min-height: 600px)`,
  );
  const [sheet, setSheet] = useState(small);
  if (!open && sheet !== small) {
    setSheet(small);
  }
  return sheet;
};
