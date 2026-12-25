import { Alert, AlertTitle, Box, Button } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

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
    >
      <AlertTitle>{title}</AlertTitle>
      <Box>{text}</Box>
      {action && (
        <Button
          color='inherit'
          size='small'
          disabled={disabled}
          sx={{ mt: 1, ml: -1.25 }}
          onClick={onAction}
        >
          {action}
        </Button>
      )}
    </Alert>
  );
};
