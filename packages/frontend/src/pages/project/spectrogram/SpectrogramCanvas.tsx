import { Box } from '@mui/material';
import { keepNearbyTouches } from '@musetric/interaction';
import { extractSpectrogramConfig } from '@musetric/spectrogram';
import { type FC, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ViewError } from '../../../components/ViewError.js';
import { ViewPending } from '../../../components/ViewPending.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useSettingsStore } from '../settings/store.js';
import { PictureLost } from './PictureLost.js';

export const SpectrogramCanvas: FC = () => {
  const { t } = useTranslation();
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>();
  const projectStatus = useEngineStore((state) => state.statuses.project);
  const spectrogramStatus = useEngineStore(
    (state) => state.statuses.spectrogram,
  );

  useEffect(() => {
    if (!canvas) return;
    return engine.spectrogram.mount(
      canvas,
      extractSpectrogramConfig(useSettingsStore.getState()),
    );
  }, [canvas]);

  if (projectStatus === 'error' || spectrogramStatus === 'error') {
    return <ViewError message={t('pages.project.progress.error.audioTrack')} />;
  }
  if (spectrogramStatus === 'lost') {
    return <PictureLost />;
  }

  return (
    <Box
      ref={keepNearbyTouches}
      sx={{ position: 'relative', width: '100%', height: '100%' }}
    >
      <Box
        component='canvas'
        ref={setCanvas}
        sx={{ width: '100%', height: '100%', display: 'block' }}
      />
      {projectStatus === 'pending' && (
        <Box
          sx={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
        >
          <ViewPending />
        </Box>
      )}
    </Box>
  );
};
