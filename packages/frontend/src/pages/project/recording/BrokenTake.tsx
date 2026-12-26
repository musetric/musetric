import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export type BrokenTakeProps = {
  by: 'microphone' | 'output';
};

export const BrokenTake: FC<BrokenTakeProps> = (props) => {
  const { by } = props;
  const { t } = useTranslation();
  const calibrating = useEngineStore((state) => state.songAside !== undefined);
  const blocked = useEngineStore(
    (state) => state.microphoneAccess.status === 'blocked',
  );

  if (by === 'output') {
    return calibrating
      ? t('pages.project.take.broken.output')
      : t('pages.project.take.refused.output');
  }
  if (blocked) {
    return calibrating
      ? t('pages.project.take.broken.access')
      : t('pages.project.take.refused.access');
  }
  return calibrating
    ? t('pages.project.take.broken.microphone')
    : t('pages.project.take.refused.microphone');
};
