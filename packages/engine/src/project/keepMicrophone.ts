import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type EngineProject } from './index.js';

export const keepMicrophoneWhileMounted = (
  project: EngineProject,
  audioSession: EngineAudioSession,
): EngineProject => ({
  ...project,
  mount: (projectId) => {
    const unmount = project.mount(projectId);
    const release = audioSession.keepMicrophone?.();
    return () => {
      release?.();
      unmount();
    };
  },
});
