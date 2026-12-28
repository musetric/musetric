import CloseIcon from '@mui/icons-material/Close';
import { Alert, Button, IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

export type OverloadNoticeProps = {
  onCalibrate?: () => void;
  onClose: () => void;
};

export const OverloadNotice: FC<OverloadNoticeProps> = (props) => {
  const { onCalibrate, onClose } = props;
  const { t } = useTranslation();

  return (
    <Alert
      severity='error'
      action={
        <>
          {onCalibrate && (
            <Button
              color='inherit'
              size='small'
              sx={{ px: 0.5, whiteSpace: 'nowrap' }}
              onClick={onCalibrate}
            >
              {t('pages.project.take.singing.calibrate')}
            </Button>
          )}
          <IconButton
            size='small'
            color='inherit'
            aria-label={t('pages.project.take.close')}
            onClick={onClose}
          >
            <CloseIcon fontSize='small' />
          </IconButton>
        </>
      }
    >
      {t('pages.project.take.singing.broken')}
    </Alert>
  );
};
