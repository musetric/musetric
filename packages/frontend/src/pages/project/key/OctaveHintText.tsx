import { type OctaveHint } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

export type OctaveHintTextProps = {
  octave: OctaveHint['octave'];
  singing: boolean;
};

export const OctaveHintText: FC<OctaveHintTextProps> = (props) => {
  const { octave, singing } = props;
  const { t } = useTranslation();

  if (singing) {
    return octave < 0
      ? t('pages.project.octaveHint.singsLower')
      : t('pages.project.octaveHint.singsHigher');
  }
  return octave < 0
    ? t('pages.project.octaveHint.sangLower')
    : t('pages.project.octaveHint.sangHigher');
};
