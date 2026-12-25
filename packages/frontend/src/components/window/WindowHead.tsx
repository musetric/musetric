import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { IconButton, Stack, Typography } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

const crossSize = 44;

export type WindowHeadProps = {
  title: string;
  caption?: string;
  action?: ReactNode;
  closeDisabled?: boolean;
  onClose: () => void;
};

export const WindowHead: FC<WindowHeadProps> = (props) => {
  const { title, caption, action, closeDisabled, onClose } = props;
  const { t } = useTranslation();

  return (
    <Stack
      direction='row'
      sx={{ flexShrink: 0, alignItems: 'center', gap: 1, pt: 1, pr: 1, pl: 4 }}
    >
      <Stack
        direction='row'
        sx={{
          flexGrow: 1,
          flexWrap: 'wrap',
          alignItems: 'baseline',
          columnGap: 2,
        }}
      >
        <Typography component='h2' sx={{ fontSize: 15, fontWeight: 700 }}>
          {title}
        </Typography>
        {caption !== undefined && (
          <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
            {caption}
          </Typography>
        )}
      </Stack>
      {action}
      <IconButton
        aria-label={t('common.window.close')}
        disabled={closeDisabled}
        onClick={onClose}
        sx={{ width: crossSize, height: crossSize, alignSelf: 'flex-start' }}
      >
        <CloseRoundedIcon />
      </IconButton>
    </Stack>
  );
};
