export type AudioDeviceKind = 'audioinput' | 'audiooutput';

const isAudioDeviceKind = (kind: string): kind is AudioDeviceKind =>
  kind === 'audioinput' || kind === 'audiooutput';

export type AudioInputSourceKind =
  'builtIn' | 'wiredHeadset' | 'bluetooth' | 'virtual' | 'unknown';

export type AudioOutputKind =
  'speaker' | 'wired' | 'usb' | 'usbHeadset' | 'bluetooth' | 'hdmi' | 'other';

export type AudioDevice = {
  deviceId: string;
  groupId: string;
  kind: AudioDeviceKind;
  label: string;
  sourceKind?: AudioInputSourceKind;
  outputKind?: AudioOutputKind;
};

export const toAudioDevices = (devices: MediaDeviceInfo[]): AudioDevice[] =>
  devices.flatMap((device) => {
    const { deviceId, groupId, kind, label } = device;
    return isAudioDeviceKind(kind) ? [{ deviceId, groupId, kind, label }] : [];
  });

export const isPseudoDefaultDeviceId = (deviceId: string) =>
  deviceId === 'default' || deviceId === 'communications';

export const isLikelyBluetoothAudioDevice = (device: AudioDevice) => {
  const label = device.label.toLowerCase();
  return (
    label.includes('bluetooth') ||
    label.includes('airpods') ||
    label.includes('buds') ||
    label.includes('wireless') ||
    label.includes('a2dp') ||
    label.includes('hands-free') ||
    label.includes('handsfree')
  );
};

export const isLikelyWiredHeadsetAudioDevice = (device: AudioDevice) => {
  const label = device.label.toLowerCase();
  if (isLikelyBluetoothAudioDevice(device)) {
    return false;
  }
  return (
    label.includes('headset') ||
    label.includes('earphone') ||
    label.includes('headphone')
  );
};

export const isLikelyBuiltInMicrophoneDevice = (device: AudioDevice) => {
  const label = device.label.toLowerCase();
  if (
    isLikelyBluetoothAudioDevice(device) ||
    isLikelyWiredHeadsetAudioDevice(device)
  ) {
    return false;
  }
  return (
    label.includes('speakerphone') ||
    label.includes('built-in') ||
    label.includes('built in') ||
    label.includes('internal') ||
    label === 'iphone microphone' ||
    label === 'ipad microphone' ||
    label === 'ipod microphone' ||
    label === 'microphone' ||
    label.startsWith('microphone ') ||
    label.startsWith('microphone(')
  );
};

export const isLikelyBuiltInAudioOutputDevice = (device: AudioDevice) => {
  const label = device.label.toLowerCase();
  if (
    isLikelyBluetoothAudioDevice(device) ||
    isLikelyWiredHeadsetAudioDevice(device)
  ) {
    return false;
  }
  return (
    label.includes('speakerphone') ||
    label.includes('speaker') ||
    label.includes('built-in') ||
    label.includes('built in') ||
    label.includes('internal')
  );
};

export const classifyAudioInputDevice = (
  device: AudioDevice,
): AudioInputSourceKind => {
  const { sourceKind } = device;
  if (sourceKind && sourceKind !== 'unknown') return sourceKind;
  if (isLikelyBluetoothAudioDevice(device)) return 'bluetooth';
  if (isLikelyWiredHeadsetAudioDevice(device)) return 'wiredHeadset';
  if (!sourceKind && isLikelyBuiltInMicrophoneDevice(device)) return 'builtIn';
  return 'unknown';
};

export type AudioOutputSourceKind =
  'builtIn' | 'wiredHeadset' | 'bluetooth' | 'unknown';

export const classifyAudioOutputDevice = (
  device: AudioDevice,
): AudioOutputSourceKind => {
  const { sourceKind } = device;
  if (
    sourceKind === 'builtIn' ||
    sourceKind === 'wiredHeadset' ||
    sourceKind === 'bluetooth'
  ) {
    return sourceKind;
  }
  if (isLikelyBluetoothAudioDevice(device)) return 'bluetooth';
  if (isLikelyWiredHeadsetAudioDevice(device)) return 'wiredHeadset';
  if (!sourceKind && isLikelyBuiltInAudioOutputDevice(device)) return 'builtIn';
  return 'unknown';
};

export const getAudioInputDevices = (devices: AudioDevice[]) =>
  devices.filter((device) => device.kind === 'audioinput');

export const getAudioOutputDevices = (devices: AudioDevice[]) =>
  devices.filter((device) => device.kind === 'audiooutput');

export const getRealAudioInputDevices = (devices: AudioDevice[]) =>
  getAudioInputDevices(devices).filter(
    (device) => !isPseudoDefaultDeviceId(device.deviceId),
  );

export const getRealAudioOutputDevices = (devices: AudioDevice[]) =>
  getAudioOutputDevices(devices).filter(
    (device) => !isPseudoDefaultDeviceId(device.deviceId),
  );

const resolveDefaultDevice = (
  pseudoDevices: AudioDevice[],
  realDevices: AudioDevice[],
) => {
  const defaultDevice = pseudoDevices.find(
    (device) => device.deviceId === 'default',
  );
  const candidates =
    defaultDevice === undefined ? pseudoDevices : [defaultDevice];

  for (const pseudoDevice of candidates) {
    if (pseudoDevice.groupId) {
      const match = realDevices.find(
        (device) => device.groupId === pseudoDevice.groupId,
      );
      if (match) return match;
    }
  }

  return undefined;
};

export const resolveDefaultAudioInputDevice = (
  devices: AudioDevice[],
): AudioDevice | undefined => {
  const pseudoDevices = getAudioInputDevices(devices).filter((device) =>
    isPseudoDefaultDeviceId(device.deviceId),
  );
  return resolveDefaultDevice(pseudoDevices, getRealAudioInputDevices(devices));
};

export const resolveDefaultAudioOutputDevice = (
  devices: AudioDevice[],
): AudioDevice | undefined => {
  const pseudoDevices = getAudioOutputDevices(devices).filter((device) =>
    isPseudoDefaultDeviceId(device.deviceId),
  );
  return resolveDefaultDevice(
    pseudoDevices,
    getRealAudioOutputDevices(devices),
  );
};

const isHeadphoneMicrophone = (device: AudioDevice) => {
  const kind = classifyAudioInputDevice(device);
  return kind === 'bluetooth' || kind === 'wiredHeadset';
};

const isBuiltInMicrophone = (device: AudioDevice) =>
  classifyAudioInputDevice(device) === 'builtIn';

const isVirtualInput = (device: AudioDevice) =>
  classifyAudioInputDevice(device) === 'virtual';

export type ResolveAudioInputDeviceOptions = {
  explicitDeviceId?: string;
};

export const resolveAudioInputDevice = (
  devices: AudioDevice[],
  options: ResolveAudioInputDeviceOptions,
): AudioDevice | undefined => {
  const realDevices = getRealAudioInputDevices(devices);
  if (realDevices.length === 0) {
    return undefined;
  }

  if (options.explicitDeviceId) {
    return realDevices.find(
      (device) => device.deviceId === options.explicitDeviceId,
    );
  }

  const defaultDevice = resolveDefaultAudioInputDevice(devices);
  if (defaultDevice && !isHeadphoneMicrophone(defaultDevice)) {
    return defaultDevice;
  }

  return (
    realDevices.find(isBuiltInMicrophone) ??
    realDevices.find(
      (device) => !isHeadphoneMicrophone(device) && !isVirtualInput(device),
    ) ??
    defaultDevice ??
    realDevices.find((device) => !isVirtualInput(device)) ??
    realDevices[0]
  );
};

export type ResolveAudioOutputDeviceOptions = {
  explicitDeviceId?: string;
};

export const resolveAudioOutputDevice = (
  devices: AudioDevice[],
  options: ResolveAudioOutputDeviceOptions,
): AudioDevice | undefined => {
  const realDevices = getRealAudioOutputDevices(devices);
  if (realDevices.length === 0) {
    return undefined;
  }

  if (options.explicitDeviceId) {
    return realDevices.find(
      (device) => device.deviceId === options.explicitDeviceId,
    );
  }

  return resolveDefaultAudioOutputDevice(devices) ?? realDevices[0];
};
