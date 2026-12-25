import {
  Button,
  DialogActions,
  DialogContent,
  Typography,
} from '@mui/material';
import { type MicrophoneBlocker } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogWindow } from '../../../components/window/DialogWindow.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';

const useBlockerText = (blocker: MicrophoneBlocker | undefined) => {
  const { t } = useTranslation();
  if (blocker === 'app') {
    return t('pages.project.microphoneAccess.app');
  }
  if (blocker === 'system') {
    return t('pages.project.microphoneAccess.system');
  }
  return t('pages.project.microphoneAccess.site');
};

export const MicrophoneAccessDialog: FC = () => {
  const { t } = useTranslation();
  const blocker = useEngineStore((state) =>
    state.microphoneAccess.status === 'blocked'
      ? state.microphoneAccess.blocker
      : undefined,
  );
  const open = useEngineStore((state) => state.microphoneAccessBoxOpen);
  const text = useBlockerText(blocker);
  const canOpenSettings =
    blocker !== undefined && engine.microphoneAccess.canOpenSettings();

  const close = () => {
    engine.microphoneAccess.closeBox();
  };

  if (!open || !blocker) {
    return undefined;
  }

  return (
    <DialogWindow
      open
      title={t('pages.project.microphoneAccess.title')}
      onClose={close}
    >
      <DialogContent>
        <Typography variant='body2' sx={{ color: 'text.secondary' }}>
          {text}
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>
          {canOpenSettings
            ? t('pages.project.microphoneAccess.notNow')
            : t('pages.project.microphoneAccess.close')}
        </Button>
        {canOpenSettings && (
          <Button
            variant='contained'
            onClick={() => {
              engine.microphoneAccess.openSettings();
            }}
          >
            {t('pages.project.microphoneAccess.openSettings')}
          </Button>
        )}
      </DialogActions>
    </DialogWindow>
  );
};
