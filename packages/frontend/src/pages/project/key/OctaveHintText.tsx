import { type VoiceOctave } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

export type OctaveHintTextProps = {
  octave: VoiceOctave;
  singing: boolean;
};

export const OctaveHintText: FC<OctaveHintTextProps> = (props) => {
  const { octave, singing } = props;
  const { t } = useTranslation();
  const sings: Record<VoiceOctave, string> = {
    [-1]: t('pages.project.octaveHint.singsLower'),
    0: t('pages.project.octaveHint.singsSame'),
    1: t('pages.project.octaveHint.singsHigher'),
  };
  const sang: Record<VoiceOctave, string> = {
    [-1]: t('pages.project.octaveHint.sangLower'),
    0: t('pages.project.octaveHint.sangSame'),
    1: t('pages.project.octaveHint.sangHigher'),
  };

  return singing ? sings[octave] : sang[octave];
};
