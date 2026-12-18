import { type FC, type ReactNode, useEffect } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';

export type AudioSettingsLifecycleProps = {
  children: ReactNode;
};

export const AudioSettingsLifecycle: FC<AudioSettingsLifecycleProps> = (
  props,
) => {
  const open = useProjectStore((state) => state.audioSettingsOpen);
  const allowed = useEngineStore(
    (state) => state.microphoneAccess.status === 'allowed',
  );

  useEffect(() => {
    if (!open || !allowed) {
      return undefined;
    }
    return engine.calibration.openPreview();
  }, [open, allowed]);

  return <>{props.children}</>;
};
