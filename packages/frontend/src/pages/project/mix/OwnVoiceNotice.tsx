import { Alert } from '@mui/material';
import {
  fullVoicePercent,
  type MonitoringRefusal,
  type MonitoringState,
  monitorLevelOf,
} from '@musetric/engine';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

const lost = { kind: 'lost' } as const;

type UnheardVoice =
  Exclude<MonitoringRefusal, { kind: 'output' }> | typeof lost;

const findUnheard = (monitoring: MonitoringState): UnheardVoice | undefined => {
  if (monitoring.status === 'lost') {
    return lost;
  }
  if (monitoring.status !== 'muted' && monitoring.status !== 'refused') {
    return undefined;
  }
  const { refusal } = monitoring;
  const awaitsOutput =
    monitoring.status === 'muted' && refusal.kind === 'unknownOutput';
  return refusal.kind === 'output' || awaitsOutput ? undefined : refusal;
};

const useUnheardText = () => {
  const { t } = useTranslation();
  const fullLevel = useEngineStore((state) =>
    monitorLevelOf(state.voiceLevel.gainDb, fullVoicePercent),
  );
  const toMost = (level: number) =>
    Math.floor((level / fullLevel) * fullVoicePercent);
  return (unheard: UnheardVoice) => {
    if (unheard.kind === 'late') {
      return t('pages.project.mix.unheard.late', {
        value: Math.round(unheard.delayMs),
      });
    }
    if (unheard.kind === 'untimed') {
      return t('pages.project.mix.unheard.untimed');
    }
    if (unheard.kind === 'unknownOutput') {
      return t('pages.project.mix.unheard.unknownOutput');
    }
    if (unheard.kind === 'feedback') {
      const most = toMost(unheard.mostLevel);
      return most < 1
        ? t('pages.project.mix.unheard.feedback.always')
        : t('pages.project.mix.unheard.feedback.above', { most });
    }
    if (unheard.kind === 'noise') {
      const most = toMost(unheard.mostLevel);
      return most < 1
        ? t('pages.project.mix.unheard.noise.always')
        : t('pages.project.mix.unheard.noise.above', { most });
    }
    if (unheard.kind === 'take') {
      return t('pages.project.mix.unheard.take');
    }
    return unheard.kind === 'lost'
      ? t('pages.project.mix.unheard.lost')
      : t('pages.project.mix.unheard.failed');
  };
};

export const OwnVoiceNotice: FC = () => {
  const unheard = useEngineStore((state) => findUnheard(state.monitoring));
  const describe = useUnheardText();
  const [closed, setClosed] = useState<UnheardVoice['kind']>();
  if (closed !== undefined && closed !== unheard?.kind) {
    setClosed(undefined);
  }

  if (!unheard || closed === unheard.kind) {
    return undefined;
  }
  return (
    <Alert
      severity='warning'
      onClose={() => {
        setClosed(unheard.kind);
      }}
    >
      {describe(unheard)}
    </Alert>
  );
};
