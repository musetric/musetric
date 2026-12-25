import CloseIcon from '@mui/icons-material/Close';
import {
  alpha,
  Box,
  Button,
  Chip,
  IconButton,
  Stack,
  Typography,
} from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { lowScreen } from '../../../components/lowScreen.js';
import {
  CalibrationNumber,
  type CalibrationNumberProps,
} from './CalibrationNumber.js';

export const calibrationWidth = 880;

const lowTitleHeight = 44;
const lowWindowMargin = 16;
const bodyLineHeight = 1.43;

const songHeight = 'clamp(230px, calc(100vh - 318px), 430px)';

export type CalibrationLayout = 'gauge' | 'song';

type LayoutSizes = {
  upright: string;
  uprightAreas: string;
  figure: number;
  lowFigure: number;
};

const getLayoutSizes = (
  layout: CalibrationLayout,
  hasRow: boolean,
): LayoutSizes => {
  if (layout === 'gauge') {
    return {
      upright: '52px 40px 240px 36px 76px auto',
      uprightAreas: '"title" "device" "figure" "row" "words" "actions"',
      figure: 388,
      lowFigure: 308,
    };
  }
  const row = hasRow ? '36px' : '0px';
  return {
    upright: `52px 40px 76px calc(${songHeight} - ${row}) ${row} auto`,
    uprightAreas: '"title" "device" "words" "figure" "row" "actions"',
    figure: 444,
    lowFigure: 288,
  };
};

export type CalibrationDeviceState = {
  icon: ReactNode;
  name: string;
  state: string;
  set: boolean;
};

export type CalibrationMessage = {
  headline: string;
  body: string;
  color: string;
};

export type CalibrationAction = {
  label: string;
  onClick?: () => void;
};

export type CalibrationFrameProps = {
  layout: CalibrationLayout;
  title: string;
  step?: string;
  device: CalibrationDeviceState;
  details: ReactNode;
  figure: ReactNode;
  row: ReactNode;
  message: CalibrationMessage;
  number?: CalibrationNumberProps;
  primary: CalibrationAction;
  secondary: CalibrationAction;
  closeDisabled: boolean;
  onClose: () => void;
};

export const CalibrationFrame: FC<CalibrationFrameProps> = (props) => {
  const { layout, title, step, device, details, figure, row, message } = props;
  const { number, primary, secondary, closeDisabled, onClose } = props;
  const { t } = useTranslation();
  const sizes = getLayoutSizes(layout, Boolean(row));

  return (
    <Box
      sx={{
        display: 'grid',
        pb: { xs: 'env(safe-area-inset-bottom)', sm: 0 },
        gridTemplateColumns: {
          xs: 'minmax(0, 1fr)',
          sm: 'minmax(0, 1fr) minmax(0, 400px)',
        },
        gridTemplateRows: {
          xs: sizes.upright,
          sm: '60px 40px 84px 44px 1fr',
        },
        gridTemplateAreas: {
          xs: sizes.uprightAreas,
          sm: '"title title" "figure device" "figure words" "figure row" "figure actions"',
        },
        '& > *': { px: { xs: 5, sm: 6 } },
        [lowScreen]: {
          gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 368px)',
          gridTemplateRows: `${lowTitleHeight}px 40px 78px 36px 1fr`,
          '& > *': { px: 4 },
        },
      }}
    >
      <Stack
        direction='row'
        sx={{
          gridArea: 'title',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Stack
          direction='row'
          sx={{ gap: 2, alignItems: 'baseline', minWidth: 0 }}
        >
          <Typography variant='h6' component='h2' noWrap>
            {title}
          </Typography>
          {step && (
            <Typography
              variant='body2'
              noWrap
              sx={{ flex: 'none', color: 'text.secondary' }}
            >
              {step}
            </Typography>
          )}
        </Stack>
        <IconButton
          aria-label={t('pages.project.calibration.close')}
          disabled={closeDisabled}
          onClick={onClose}
          sx={{ mr: { xs: -4, sm: -3 } }}
        >
          <CloseIcon />
        </IconButton>
      </Stack>
      <Stack
        direction='row'
        sx={{ gridArea: 'device', gap: 2.5, alignItems: 'center' }}
      >
        <Box sx={{ display: 'flex', color: 'text.secondary' }}>
          {device.icon}
        </Box>
        <Typography variant='body2' noWrap>
          {device.name}
        </Typography>
        <Chip
          size='small'
          label={device.state}
          sx={(theme) => {
            const color = device.set
              ? theme.palette.primary.main
              : theme.palette.warning.main;
            return {
              flex: 'none',
              bgcolor: alpha(color, 0.18),
              color,
              fontWeight: 500,
              fontVariantNumeric: 'tabular-nums',
            };
          }}
        />
        {details}
      </Stack>
      <Box
        sx={{
          gridArea: 'figure',
          height: { sm: sizes.figure },
          pt: { xs: 2, sm: 0 },
          pb: { sm: 5 },
          display: 'flex',
          justifyContent: 'center',
          [lowScreen]: {
            height: `min(${sizes.lowFigure}px, calc(100dvh - ${lowTitleHeight + lowWindowMargin}px))`,
            pb: 3,
          },
        }}
      >
        {figure}
      </Box>
      <Stack
        direction='row'
        sx={{ gridArea: 'row', gap: 3, alignItems: 'center' }}
      >
        {row}
      </Stack>
      {number ? (
        <Stack sx={{ gridArea: 'words', pt: 1 }}>
          <CalibrationNumber {...number} />
        </Stack>
      ) : (
        <Stack role='status' sx={{ gridArea: 'words', pt: 1, gap: 1 }}>
          <Typography
            variant='subtitle1'
            noWrap
            sx={{ fontWeight: 500, color: message.color }}
          >
            {message.headline}
          </Typography>
          <Typography
            variant='body2'
            sx={{
              color: 'text.secondary',
              lineHeight: bodyLineHeight,
              overflow: 'hidden',
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: 2,
            }}
          >
            {message.body}
          </Typography>
        </Stack>
      )}
      <Box
        sx={{
          gridArea: 'actions',
          alignSelf: 'end',
          pt: 3,
          pb: 5,
          gap: 2,
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          [lowScreen]: { pt: 1.5, pb: 3 },
        }}
      >
        <Button
          size='large'
          disabled={!secondary.onClick}
          onClick={secondary.onClick}
          sx={{ whiteSpace: 'nowrap' }}
        >
          {secondary.label}
        </Button>
        <Button
          variant='contained'
          size='large'
          disabled={!primary.onClick}
          onClick={primary.onClick}
          sx={{ whiteSpace: 'nowrap' }}
        >
          {primary.label}
        </Button>
      </Box>
    </Box>
  );
};
