import { leastGainDb, mostGainDb } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { type HandleScale } from '../calibration/handleScale.js';
import { ScaleHandle } from '../calibration/ScaleHandle.js';
import { getMark, type VoiceHandle, wholeDb } from './voiceHandle.js';
import { signGain } from './voiceWords.js';

const gainScale: HandleScale = {
  min: leastGainDb,
  max: mostGainDb,
  ticks: { small: 1, medium: 5, large: 10 },
  labels: [-20, 0, 20, 40],
};

export type GainHandleProps = {
  handle: VoiceHandle;
  markLabel: string;
  good: boolean;
  onTurn: (gainDb: number) => void;
};

export const GainHandle: FC<GainHandleProps> = (props) => {
  const { handle, markLabel, good, onTurn } = props;
  const { t } = useTranslation();
  const mark = getMark(handle.markDb);

  return (
    <ScaleHandle
      label={t('pages.project.audioSettings.voiceLevel.title')}
      scale={{
        ...gainScale,
        mark:
          mark === undefined ? undefined : { value: mark, label: markLabel },
      }}
      value={wholeDb(handle.gainDb)}
      shown={{
        text: signGain(handle.gainDb),
        unit: t('pages.project.voiceCalibration.number.unit'),
      }}
      good={good}
      onTurn={onTurn}
    />
  );
};
