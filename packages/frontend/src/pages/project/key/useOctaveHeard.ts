import { type VoiceOctave } from '@musetric/engine';
import { useTranslation } from 'react-i18next';

export const useOctaveHeard = () => {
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
  return (octave: VoiceOctave, singing: boolean): string =>
    singing ? sings[octave] : sang[octave];
};
