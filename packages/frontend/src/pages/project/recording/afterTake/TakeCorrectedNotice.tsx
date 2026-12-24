import { getActiveRecording, isPlaying } from '@musetric/engine';
import { type FC } from 'react';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { type CorrectedTake, useProjectStore } from '../../store.js';
import { TakeNotice } from '../TakeNotice.js';
import { useCorrectionTexts } from './useCorrectionTexts.js';

export type TakeCorrectedNoticeProps = {
  corrected: CorrectedTake;
};

export const TakeCorrectedNotice: FC<TakeCorrectedNoticeProps> = (props) => {
  const { recordingId, addedDb, putBack } = props.corrected;
  const texts = useCorrectionTexts();
  const setCorrectedTake = useProjectStore((state) => state.setCorrectedTake);
  const calibrating = useProjectStore(
    (state) => state.voiceCalibrationPrompt !== undefined,
  );
  const away = useEngineStore(
    (state) =>
      isPlaying(state) || getActiveRecording(state)?.id !== recordingId,
  );

  if (calibrating || away) {
    return undefined;
  }

  return (
    <TakeNotice
      severity='info'
      {...texts.done(addedDb)}
      onAction={() => {
        void putBack();
      }}
      onClose={() => {
        setCorrectedTake(undefined);
      }}
    />
  );
};
