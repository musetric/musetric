import { useMediaQuery } from '@mui/material';

export const singleRowMinWidth = 720;

export const useSingleRow = (): boolean =>
  useMediaQuery((theme) => theme.breakpoints.up(singleRowMinWidth));
