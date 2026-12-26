import {
  getOutputLatencyFrameCount,
  type RecordingLatencySource,
} from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export type TimingStatus = {
  source: RecordingLatencySource;
  text: string;
};

export const useTimingStatus = (): TimingStatus => {
  const { t } = useTranslation();
  const source = useEngineStore((state) => state.latencySource);
  const frameCount = useEngineStore(getOutputLatencyFrameCount);
  const value = Math.round((frameCount / engine.opened.sampleRate) * 1000);
  const texts: Record<RecordingLatencySource, string> = {
    calibrated: t('pages.project.audioSettings.timing.calibrated', { value }),
    estimated: t('pages.project.audioSettings.needed'),
    manual: t('pages.project.audioSettings.timing.manual', { value }),
  };
  return { source, text: texts[source] };
};
