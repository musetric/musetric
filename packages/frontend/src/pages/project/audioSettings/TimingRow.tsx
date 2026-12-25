import { type RecordingLatencySource } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { CalibrationRow, type CalibrationRowMark } from './CalibrationRow.js';
import { useTimingStatus } from './useTimingStatus.js';

const marks: Record<RecordingLatencySource, CalibrationRowMark> = {
  calibrated: 'calibrated',
  estimated: 'missing',
  manual: 'manual',
};

export type TimingRowProps = {
  disabled: boolean;
};

export const TimingRow: FC<TimingRowProps> = (props) => {
  const { disabled } = props;
  const { t } = useTranslation();
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const setCalibrationPrompt = useProjectStore(
    (state) => state.setCalibrationPrompt,
  );
  const { source, text } = useTimingStatus();

  return (
    <CalibrationRow
      title={t('pages.project.audioSettings.timing.title')}
      mark={marks[source]}
      status={text}
      disabled={disabled}
      onClick={() => {
        void engine.microphoneAccess.use().then((allowed) => {
          if (allowed) {
            setAudioSettingsOpen(false);
            setCalibrationPrompt('settings');
          }
        });
      }}
    />
  );
};
