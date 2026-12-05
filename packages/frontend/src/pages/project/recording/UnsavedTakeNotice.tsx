import { Alert } from '@mui/material';
import { type api } from '@musetric/api';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';

export type UnsavedTakeNoticeProps = {
  name: string;
  cause: api.recording.UnsavedCause;
};

export const UnsavedTakeNotice: FC<UnsavedTakeNoticeProps> = (props) => {
  const { name, cause } = props;
  const { t } = useTranslation();
  const [closed, setClosed] = useState(false);

  if (closed) {
    return undefined;
  }
  return (
    <Alert
      severity='warning'
      onClose={() => {
        setClosed(true);
      }}
    >
      {cause === 'diskFull' &&
        t('pages.project.take.unsaved.diskFull', { name })}
      {cause === 'failed' && t('pages.project.take.unsaved.failed', { name })}
      {cause === 'damaged' && t('pages.project.take.unsaved.damaged', { name })}
    </Alert>
  );
};
