import {
  type AudioDevice,
  type AudioDeviceKind,
  isPseudoDefaultDeviceId,
} from '@musetric/audio/recording';
import { type NativePort } from './nativeCapture.js';

const chromiumSuffix = / \((?:[\da-f]{4}:[\da-f]{4}|Bluetooth)\)$/u;

const isNamed = (label: string, device: AudioDevice) =>
  device.label === label || device.label.replace(chromiumSuffix, '') === label;

export type DesktopDevice = {
  nativeId: string;
  port: NativePort;
};

export const matchDesktopDevices = (
  kind: AudioDeviceKind,
  ports: NativePort[],
  devices: AudioDevice[],
): DesktopDevice[] => {
  const pageDevices = devices.filter(
    (device) =>
      device.kind === kind && !isPseudoDefaultDeviceId(device.deviceId),
  );
  return ports.map((port) => {
    const named = pageDevices.filter((device) => isNamed(port.label, device));
    const twins = ports.filter((other) => other.label === port.label);
    const page =
      port.label !== '' && named.length === 1 && twins.length === 1
        ? named[0]
        : undefined;
    return {
      nativeId: port.id,
      port: page
        ? { id: page.deviceId, label: page.label, groupId: page.groupId }
        : port,
    };
  });
};

export const toNativeDeviceId = (
  devices: DesktopDevice[],
  pageId: string | undefined,
) => devices.find((device) => device.port.id === pageId)?.nativeId ?? pageId;

export const toPageDeviceId = (devices: DesktopDevice[], nativeId: string) =>
  devices.find((device) => device.nativeId === nativeId)?.port.id ?? nativeId;
