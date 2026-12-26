import { type VoiceLevelState } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useTakeSong } from '../takeSong.js';
import { openVoiceCalibration } from '../voiceCalibration/openVoiceCalibration.js';
import { useVoiceNumber } from '../voiceCalibration/useVoiceNumber.js';
import { CalibrationRow, type CalibrationRowMark } from './CalibrationRow.js';

const getMark = (voiceLevel: VoiceLevelState): CalibrationRowMark => {
  if (!voiceLevel.set) {
    return 'missing';
  }
  return voiceLevel.singerGainDb === undefined ? 'manual' : 'calibrated';
};

const useStatus = (mark: CalibrationRowMark): string => {
  const { t } = useTranslation();
  const { text, standing } = useVoiceNumber();
  const texts: Record<CalibrationRowMark, string> = {
    calibrated: t('pages.project.audioSettings.voiceLevel.calibrated', {
      number: text,
      standing,
    }),
    manual: t('pages.project.audioSettings.voiceLevel.manual', {
      number: text,
    }),
    missing: t('pages.project.audioSettings.needed'),
  };
  return texts[mark];
};

const useCaption = (voiceLevel: VoiceLevelState): string | undefined => {
  const { t } = useTranslation();
  if (voiceLevel.refused) {
    return t('pages.project.audioSettings.voiceLevel.speaker');
  }
  return voiceLevel.songReachesMicrophone
    ? t('pages.project.audioSettings.voiceLevel.speakerTakenOut')
    : undefined;
};

export type VoiceLevelRowProps = {
  projectId: number;
  disabled: boolean;
};

export const VoiceLevelRow: FC<VoiceLevelRowProps> = (props) => {
  const { projectId, disabled } = props;
  const { t } = useTranslation();
  const voiceLevel = useEngineStore((state) => state.voiceLevel);
  const song = useTakeSong(projectId);
  const mark = getMark(voiceLevel);

  return (
    <CalibrationRow
      title={t('pages.project.audioSettings.voiceLevel.title')}
      mark={mark}
      status={useStatus(mark)}
      caption={useCaption(voiceLevel)}
      disabled={disabled || voiceLevel.refused || !engine.supports('recording')}
      onClick={() => {
        openVoiceCalibration('settings', song);
      }}
    />
  );
};
