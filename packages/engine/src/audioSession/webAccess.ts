import { type MicrophoneAccess, type MicrophoneBlocker } from '../state.js';
import { type DesktopSystem, readDesktopSystem } from './desktopSystem.js';
import { type EngineMicrophoneRequest } from './engineAudioSession.js';
import { type HeldMicrophone } from './heldMicrophone.js';

const windowsSettings = 'ms-settings:privacy-microphone';
const macSettings =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

const systemSettings: Record<DesktopSystem, string> = {
  windows: windowsSettings,
  macos: macSettings,
};

const readSystemSettings = (): string | undefined => {
  const system = readDesktopSystem();
  return system && systemSettings[system];
};

export const canOpenSystemMicrophoneSettings = (blocker: MicrophoneBlocker) =>
  blocker === 'system' && readSystemSettings() !== undefined;

export const openSystemMicrophoneSettings = (blocker: MicrophoneBlocker) => {
  const settings = readSystemSettings();
  if (blocker === 'system' && settings) {
    window.location.assign(settings);
  }
};

export const readWebMicrophoneRefusal = (
  error: unknown,
): MicrophoneBlocker | undefined => {
  if (!(error instanceof DOMException) || error.name !== 'NotAllowedError') {
    return undefined;
  }
  return error.message.toLowerCase().includes('system') ? 'system' : 'site';
};

const accessOfPermission: Record<PermissionState, MicrophoneAccess> = {
  granted: { status: 'allowed' },
  prompt: { status: 'unasked' },
  denied: { status: 'blocked', blocker: 'site' },
};

const queryMicrophonePermission = async (): Promise<
  PermissionStatus | undefined
> => {
  if (!('permissions' in navigator)) {
    return undefined;
  }
  try {
    return await navigator.permissions.query({ name: 'microphone' });
  } catch (error) {
    console.error('The browser does not tell the microphone permission', error);
    return undefined;
  }
};

export const readWebMicrophoneAccess = async (): Promise<
  MicrophoneAccess | undefined
> => {
  const permission = await queryMicrophonePermission();
  return permission && accessOfPermission[permission.state];
};

export const askWebMicrophoneAccess = async (
  held: HeldMicrophone,
  request: EngineMicrophoneRequest,
): Promise<MicrophoneAccess | undefined> => {
  try {
    const use = await held.use(request.deviceId);
    use.release();
    return { status: 'allowed' };
  } catch (error) {
    const blocker = readWebMicrophoneRefusal(error);
    if (blocker) {
      return { status: 'blocked', blocker };
    }
    console.error('Failed to ask for the microphone', error);
    return readWebMicrophoneAccess();
  }
};

export const subscribeWebMicrophoneAccess = (listener: () => void) => {
  const watch: { permission?: PermissionStatus; stopped: boolean } = {
    stopped: false,
  };
  void queryMicrophonePermission().then((permission) => {
    if (!permission || watch.stopped) {
      return;
    }
    watch.permission = permission;
    permission.addEventListener('change', listener);
  });
  return () => {
    watch.stopped = true;
    watch.permission?.removeEventListener('change', listener);
  };
};
