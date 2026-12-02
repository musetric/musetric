import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import {
  linkPageInspector,
  linkPageSocket,
  openConsoleRelay,
} from './relay.js';

const androidPackage = 'com.musetric.client.dev';
const projectPath = /\/project\/(\d+)/;

const targetListSchema = z.array(
  z.object({
    type: z.string(),
    url: z.string(),
    webSocketDebuggerUrl: z.string().optional(),
  }),
);

export type DeviceKind = 'android' | 'chrome' | 'desktop' | 'mac' | 'iphone';

export type MeasureDevice = {
  kind: DeviceKind;
  serial?: string;
  port: number;
};

const runAdb = (device: MeasureDevice, args: string[]) =>
  execFileSync(
    'adb',
    device.serial === undefined ? args : ['-s', device.serial, ...args],
    { encoding: 'utf8' },
  ).trim();

const forwardAndroid = (device: MeasureDevice) => {
  const pid = runAdb(device, ['shell', 'pidof', androidPackage]);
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

const openProjectFirst = (device: MeasureDevice) =>
  new Error(`Open a project in Musetric on the ${device.kind} first`);

const findProjectTarget = async (port: number) => {
  const response = await fetch(`http://127.0.0.1:${port}/json`);
  const targets = targetListSchema.parse(await response.json());
  return targets.find(
    (target) =>
      target.type === 'page' &&
      projectPath.test(target.url) &&
      target.webSocketDebuggerUrl !== undefined,
  );
};

export type DevicePage = {
  webSocketUrl: string;
  projectId: number;
  close: () => void;
};

type DeviceTarget = Omit<DevicePage, 'projectId'> & { url: string };

const openTarget = async (device: MeasureDevice): Promise<DeviceTarget> => {
  if (device.kind === 'mac') {
    return openConsoleRelay(device.port, linkPageSocket);
  }
  const close =
    device.kind === 'android' ? forwardAndroid(device) : () => undefined;
  const target = await findProjectTarget(device.port).catch(
    (error: unknown) => {
      close();
      throw error;
    },
  );
  if (!target?.webSocketDebuggerUrl) {
    close();
    throw openProjectFirst(device);
  }
  if (device.kind === 'iphone') {
    return openConsoleRelay(
      0,
      linkPageInspector(target.url, target.webSocketDebuggerUrl),
    );
  }
  return { url: target.url, webSocketUrl: target.webSocketDebuggerUrl, close };
};

export const openDevicePage = async (
  device: MeasureDevice,
): Promise<DevicePage> => {
  const target = await openTarget(device);
  const projectId = projectPath.exec(target.url)?.[1];
  if (projectId === undefined) {
    target.close();
    throw openProjectFirst(device);
  }
  return {
    webSocketUrl: target.webSocketUrl,
    projectId: Number(projectId),
    close: target.close,
  };
};
