import { type MicrophoneDenial } from '../state.js';
import { type DesktopSystem, readDesktopSystem } from './desktopSystem.js';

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

export const readWebMicrophoneDenial = (
  error: unknown,
): MicrophoneDenial | undefined => {
  if (!(error instanceof DOMException) || error.name !== 'NotAllowedError') {
    return undefined;
  }
  return error.message.toLowerCase().includes('system') ? 'system' : 'page';
};

export const canOpenWebMicrophoneSettings = (denial: MicrophoneDenial) =>
  denial === 'system' && readSystemSettings() !== undefined;

export const openWebMicrophoneSettings = (denial: MicrophoneDenial) => {
  const settings = readSystemSettings();
  if (denial === 'system' && settings) {
    window.location.assign(settings);
  }
};
