import { Alert, AlertTitle, Box, Button } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { type MovedTake, useProjectStore } from '../store.js';

export type TakeMovedNoticeProps = {
  moved: MovedTake;
};

export const TakeMovedNotice: FC<TakeMovedNoticeProps> = (props) => {
  const { projectId, takeId, laterSeconds, movedFrames } = props.moved;
  const { t, i18n } = useTranslation();
  const setMovedTake = useProjectStore((state) => state.setMovedTake);

  const seconds = new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(laterSeconds));

  return (
    <Alert
      severity='info'
      closeText={t('pages.project.take.moved.close')}
      onClose={() => {
        setMovedTake(undefined);
      }}
    >
      <AlertTitle>
        {laterSeconds > 0
          ? t('pages.project.take.moved.earlier', { seconds })
          : t('pages.project.take.moved.later', { seconds })}
      </AlertTitle>
      <Box>{t('pages.project.take.moved.text')}</Box>
      <Button
        color='inherit'
        size='small'
        sx={{ mt: 1, ml: -1.25 }}
        onClick={() => {
          void engine.project
            .changeTake(projectId, takeId, { movedFrames })
            .then((outcome) => {
              if (outcome.status !== 'failed') {
                setMovedTake(undefined);
              }
            });
        }}
      >
        {t('pages.project.take.moved.undo')}
      </Button>
    </Alert>
  );
};
