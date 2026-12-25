import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import { Box, ButtonBase, Stack, Typography } from '@mui/material';
import { type FC } from 'react';

export type CalibrationRowMark = 'calibrated' | 'manual' | 'missing';

type MarkProps = {
  mark: CalibrationRowMark;
};

const Mark: FC<MarkProps> = (props) => {
  const { mark } = props;

  if (mark === 'calibrated') {
    return <CheckRoundedIcon sx={{ fontSize: 16, color: 'primary.main' }} />;
  }
  return (
    <Box
      sx={{
        width: 8,
        height: 8,
        borderRadius: '50%',
        bgcolor: mark === 'missing' ? 'warning.main' : 'text.secondary',
      }}
    />
  );
};

export type CalibrationRowProps = {
  title: string;
  mark: CalibrationRowMark;
  status: string;
  caption?: string;
  disabled: boolean;
  onClick: () => void;
};

export const CalibrationRow: FC<CalibrationRowProps> = (props) => {
  const { title, mark, status, caption, disabled, onClick } = props;

  return (
    <Stack>
      <ButtonBase
        disabled={disabled}
        onClick={onClick}
        sx={{
          minHeight: 60,
          mx: -2,
          px: 2,
          borderRadius: 1,
          justifyContent: 'flex-start',
          textAlign: 'left',
          gap: 3,
          '&.Mui-disabled': { opacity: 0.5 },
        }}
      >
        <Stack sx={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Typography variant='body1'>{title}</Typography>
          <Stack direction='row' sx={{ gap: 2, alignItems: 'center' }}>
            <Box
              sx={{
                flexShrink: 0,
                display: 'grid',
                placeItems: 'center',
                width: 16,
                height: 16,
              }}
            >
              <Mark mark={mark} />
            </Box>
            <Typography variant='body2' noWrap sx={{ color: 'text.secondary' }}>
              {status}
            </Typography>
          </Stack>
        </Stack>
        <ChevronRightRoundedIcon sx={{ color: 'text.secondary' }} />
      </ButtonBase>
      {caption !== undefined && (
        <Typography variant='caption' sx={{ color: 'text.secondary' }}>
          {caption}
        </Typography>
      )}
    </Stack>
  );
};
