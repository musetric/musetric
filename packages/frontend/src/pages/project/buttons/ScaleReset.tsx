import RestartAltIcon from '@mui/icons-material/RestartAlt';
import { Button } from '@mui/material';
import { isRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playHaptic } from '../haptics.js';

export type ScaleResetProps = {
  original: boolean;
  onReset: () => void;
};

export const ScaleReset: FC<ScaleResetProps> = (props) => {
  const { original, onReset } = props;
  const { t } = useTranslation();
  const recording = useEngineStore(isRecording);

  if (original) {
    return undefined;
  }
  return (
    <Button
      size='small'
      color='primary'
      disabled={recording}
      startIcon={<RestartAltIcon fontSize='small' />}
      onClick={() => {
        playHaptic('detent');
        onReset();
      }}
      sx={{ fontSize: 14 }}
    >
      {t('pages.project.player.controls.reset')}
    </Button>
  );
};
