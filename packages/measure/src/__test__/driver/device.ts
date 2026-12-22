import { execFileSync } from 'node:child_process';
import { linkChromiumPage } from './chromium.js';
import { type LinkEnds, type PageLink } from './link.js';
import { linkIphonePage, linkMacPage } from './webkit.js';

export const androidPackage = 'com.musetric.client.dev';

export type DeviceKind = 'android' | 'chrome' | 'desktop' | 'mac' | 'iphone';

export type MeasureDevice = {
  kind: DeviceKind;
  serial?: string;
  packageId?: string;
  port: number;
  projectId?: number;
};

const runAdb = (device: MeasureDevice, args: string[]) =>
  execFileSync(
    'adb',
    device.serial === undefined ? args : ['-s', device.serial, ...args],
    { encoding: 'utf8' },
  ).trim();

const forwardAndroid = (device: MeasureDevice) => {
  const pid = runAdb(device, [
    'shell',
    'pidof',
    device.packageId ?? androidPackage,
  ]);
  if (pid === '') {
    throw new Error('Musetric is not running on the phone');
  }
  runAdb(device, [
    'forward',
    `tcp:${device.port}`,
    `localabstract:webview_devtools_remote_${pid}`,
  ]);
  return () => {
    runAdb(device, ['forward', '--remove', `tcp:${device.port}`]);
  };
};

const linkAndroidPage = async (
  device: MeasureDevice,
  ends: LinkEnds,
): Promise<PageLink> => {
  const stopForwarding = forwardAndroid(device);
  const link = await linkChromiumPage(device.port, ends).catch(
    (error: unknown) => {
      stopForwarding();
      throw error;
    },
  );
  return {
    ...link,
    close: () => {
      link.close();
      stopForwarding();
    },
  };
};

export const deviceLinks: Record<
  DeviceKind,
  (device: MeasureDevice, ends: LinkEnds) => Promise<PageLink>
> = {
  android: linkAndroidPage,
  chrome: async (device, ends) => linkChromiumPage(device.port, ends),
  desktop: async (device, ends) => linkChromiumPage(device.port, ends),
  mac: async (device, ends) => linkMacPage(device.port, ends),
  iphone: async (device, ends) => linkIphonePage(device.port, ends),
};
