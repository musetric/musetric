import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { Button } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

export type CalibrationDetailsProps = {
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
};

export const CalibrationDetails: FC<CalibrationDetailsProps> = (props) => {
  const { open, disabled, onToggle } = props;
  const { t } = useTranslation();
  return (
    <Button
      aria-expanded={open}
      disabled={disabled}
      onClick={onToggle}
      endIcon={
        <ExpandMoreRoundedIcon
          sx={{ transform: open ? 'rotate(180deg)' : undefined }}
        />
      }
      sx={{ ml: 'auto', color: 'text.secondary' }}
    >
      {t('pages.project.audioSettings.timing.details')}
    </Button>
  );
};
