import {
  getOutputLatencyFrameCount,
  getRecordingLatencyFrameCount,
  type RecordingLatencySource,
} from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export type TimingStatus = {
  source: RecordingLatencySource;
  seconds: string;
  text: string;
};

export const useTimingStatus = (): TimingStatus => {
  const { t } = useTranslation();
  const source = useEngineStore((state) => state.latencySource);
  const outputFrameCount = useEngineStore(getOutputLatencyFrameCount);
  const latencyFrameCount = useEngineStore(getRecordingLatencyFrameCount);
  const { sampleRate } = engine.opened;
  const frameCount = source === 'manual' ? latencyFrameCount : outputFrameCount;
  const seconds = (frameCount / sampleRate).toFixed(2);
  const texts: Record<RecordingLatencySource, string> = {
    calibrated: t('pages.project.audioSettings.timing.calibrated', { seconds }),
    estimated: t('pages.project.audioSettings.timing.needed'),
    manual: t('pages.project.audioSettings.timing.manual', { seconds }),
  };
  return { source, seconds, text: texts[source] };
};
