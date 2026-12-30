import {
  canHearVoice,
  type MonitoringRefusal,
  type MonitoringState,
} from '@musetric/engine';
import { useState } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';

const lost = { kind: 'lost' } as const;

export type UnheardVoice =
  | Exclude<MonitoringRefusal, { kind: 'output' } | { kind: 'left' }>
  | typeof lost;

const findUnheard = (monitoring: MonitoringState): UnheardVoice | undefined => {
  if (monitoring.status === 'lost') {
    return lost;
  }
  if (monitoring.status !== 'muted' && monitoring.status !== 'refused') {
    return undefined;
  }
  const { refusal } = monitoring;
  if (refusal.kind === 'output' || refusal.kind === 'left') {
    return undefined;
  }
  const awaitsOutput =
    monitoring.status === 'muted' && refusal.kind === 'unknownOutput';
  return awaitsOutput ? undefined : refusal;
};

type Told = {
  kind?: UnheardVoice['kind'];
  failure: boolean;
  closed: boolean;
};

export type UnheardVoiceNotice = {
  unheard: UnheardVoice;
  failure: boolean;
  close: () => void;
};

export const useUnheardVoice = (): UnheardVoiceNotice | undefined => {
  const unheard = useEngineStore((state) => findUnheard(state.monitoring));
  const outputHeard = useEngineStore(canHearVoice);
  const mixOpen = useProjectStore((state) => state.mixAnchorEl !== undefined);
  const [told, setTold] = useState<Told>({ failure: false, closed: false });
  if (told.kind !== unheard?.kind) {
    setTold({
      kind: unheard?.kind,
      failure: outputHeard || mixOpen,
      closed: false,
    });
  }

  if (!unheard || told.closed) {
    return undefined;
  }
  return {
    unheard,
    failure: told.failure,
    close: () => {
      setTold({ ...told, closed: true });
    },
  };
};
