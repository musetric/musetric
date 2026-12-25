import { Alert, AlertTitle, Box, Button } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { oneLineScreen } from '../mix/rowLayout.js';

const actionBesideTitle = {
  [oneLineScreen]: {
    py: 0,
    '& .MuiAlert-message': { display: 'grid', gridTemplateColumns: '1fr auto' },
  },
};

export type TakeNoticeProps = {
  severity: 'info' | 'warning' | 'error';
  title: string;
  text: string;
  action?: string;
  disabled?: boolean;
  onAction: () => void;
  onClose: () => void;
};

export const TakeNotice: FC<TakeNoticeProps> = (props) => {
  const { severity, title, text, action, disabled, onAction, onClose } = props;
  const { t } = useTranslation();

  return (
    <Alert
      severity={severity}
      closeText={t('pages.project.take.close')}
      onClose={onClose}
      sx={actionBesideTitle}
    >
      <AlertTitle>{title}</AlertTitle>
      <Box sx={{ gridColumn: '1 / 3' }}>{text}</Box>
      {action && (
        <Button
          color='inherit'
          size='small'
          disabled={disabled}
          sx={{
            gridArea: '1 / 2',
            mt: 1,
            ml: -1.25,
            [oneLineScreen]: { mt: 0 },
          }}
          onClick={onAction}
        >
          {action}
        </Button>
      )}
    </Alert>
  );
};
