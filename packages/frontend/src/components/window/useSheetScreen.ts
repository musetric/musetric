import { useMediaQuery } from '@mui/material';

export const useSheetScreen = (): boolean =>
  !useMediaQuery(
    (theme) => `${theme.breakpoints.up('sm')} and (min-height: 600px)`,
  );
