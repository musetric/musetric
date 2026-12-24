import {
  type AudioDevice,
  type AudioDeviceKind,
  isPseudoDefaultDeviceId,
} from '@musetric/audio/recording';
import { Channel } from '@tauri-apps/api/core';
import { z } from 'zod';
import { call } from '../native/bridge.js';
import { outputKindSchema } from '../native/monitoringBridge.js';
import {
  type EngineOutputVolume,
  type MicrophoneAccess,
  type MicrophoneBlocker,
} from '../state.js';
import { readDesktopSystem } from './desktopSystem.js';
import {
  type EngineAudioSession,
  microphoneAccessDenied,
} from './engineAudioSession.js';
import {
  canOpenSystemMicrophoneSettings,
  openSystemMicrophoneSettings,
} from './webAccess.js';

const deviceChangeDelayMs = 500;
const androidDeviceChangeDelayMs = 100;

const portSchema = z.object({
  id: z.string(),
  label: z.string(),
  sourceKind: z
    .enum(['builtIn', 'wiredHeadset', 'bluetooth', 'virtual', 'unknown'])
    .optional(),
  outputKind: outputKindSchema.optional(),
});

const devicesSchema = z.object({
  inputs: z.array(portSchema),
  defaultInput: z.string().optional(),
  outputs: z.array(portSchema),
  defaultOutput: z.string().optional(),
});

const accessSchema = z.enum(['allowed', 'unasked', 'blocked']);

const phoneSchema = z.object({
  model: z.string(),
  builtInIds: z.array(z.string()),
});

const volumeSchema = z.object({
  volume: z.number(),
  steps: z.number(),
});

const toAccess = (
  answer: unknown,
  blocker: MicrophoneBlocker,
): MicrophoneAccess => {
  const status = accessSchema.parse(answer);
  return status === 'blocked' ? { status, blocker } : { status };
};

type VolumeListener = (volume: EngineOutputVolume) => void;

const createOutputVolumes = () => {
  const listeners = new Set<VolumeListener>();
  let latest: EngineOutputVolume | undefined = undefined;
  let watching = false;
  const tell = (volume: EngineOutputVolume) => {
    latest = volume;
    listeners.forEach((listener) => {
      listener(volume);
    });
  };
  const watch = () => {
    watching = true;
    void call('watch_output_volume', {
      onChange: new Channel<unknown>((body) => {
        tell(volumeSchema.parse(body));
      }),
    }).catch((error: unknown) => {
      console.error('Failed to watch the output volume', error);
    });
  };
  return {
    subscribe: (listener: VolumeListener) => {
      listeners.add(listener);
      if (latest) {
        listener(latest);
      }
      if (!watching) {
        watch();
      }
      return () => {
        listeners.delete(listener);
      };
    },
    write: async (volume: number) => {
      const written = volumeSchema.parse(
        await call('set_output_volume', { volume }),
      );
      tell(written);
      return written;
    },
  };
};

type Port = z.infer<typeof portSchema>;

const toAudioDevice = (
  kind: AudioDeviceKind,
  port: Port,
  deviceId = port.id,
): AudioDevice => ({
  deviceId,
  groupId: `${kind}-${port.id}`,
  kind,
  label: port.label,
  sourceKind: port.sourceKind,
  outputKind: port.outputKind,
});

const toAudioDevices = (
  kind: AudioDeviceKind,
  ports: Port[],
  defaultId: string | undefined,
): AudioDevice[] => {
  const defaultPort = ports.find((port) => port.id === defaultId);
  return [
    ...(defaultPort ? [toAudioDevice(kind, defaultPort, 'default')] : []),
    ...ports.map((port) => toAudioDevice(kind, port)),
  ];
};

const createDeviceChanges = (delayMs: number) => {
  const listeners = new Set<() => void>();
  let timeout: number | undefined = undefined;
  return {
    notify: () => {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => {
        for (const listener of listeners) {
          listener();
        }
      }, delayMs);
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export const createEngineDevices = (
  web: EngineAudioSession,
): EngineAudioSession => {
  const desktop = readDesktopSystem();
  const blocker: MicrophoneBlocker = desktop ? 'system' : 'app';
  const deviceChanges = createDeviceChanges(
    navigator.userAgent.includes('Android')
      ? androidDeviceChangeDelayMs
      : deviceChangeDelayMs,
  );
  let lastListedOutputs: Port[] = [];
  const outputVolumes = createOutputVolumes();
  void call('watch_devices', {
    onChange: new Channel<unknown>(deviceChanges.notify),
  }).catch((error: unknown) => {
    console.error('Failed to watch the audio devices', error);
  });

  return {
    ...web,
    openMicrophone: async () =>
      Promise.reject(new Error('The native engine opens the microphone')),
    enumerateDevices: async () => {
      const { inputs, defaultInput, outputs, defaultOutput } =
        devicesSchema.parse(await call('audio_devices'));
      if (desktop || outputs.length > 0) {
        lastListedOutputs = outputs;
      }
      return [
        ...toAudioDevices('audioinput', inputs, defaultInput),
        ...toAudioDevices(
          'audiooutput',
          lastListedOutputs,
          defaultOutput ?? lastListedOutputs[0]?.id,
        ),
      ];
    },
    ...(desktop === 'windows' && {
      findNativeOutput: async (deviceId: string) =>
        Promise.resolve(
          isPseudoDefaultDeviceId(deviceId) ? undefined : deviceId,
        ),
    }),
    subscribeDevices: deviceChanges.subscribe,
    readMicrophoneAccess: async () =>
      toAccess(await call('microphone_access'), blocker),
    askMicrophoneAccess: async () =>
      toAccess(await call('ask_microphone'), blocker),
    subscribeMicrophoneAccess: () => () => undefined,
    prepareNativeInput: async () =>
      phoneSchema.parse(await call('prepare_input')),
    subscribeOutputVolume: outputVolumes.subscribe,
    writeOutputVolume: outputVolumes.write,
    readMicrophoneRefusal: (error) =>
      error instanceof Error && error.message === microphoneAccessDenied
        ? blocker
        : undefined,
    canOpenMicrophoneSettings: (by) =>
      desktop ? canOpenSystemMicrophoneSettings(by) : by === 'app',
    openMicrophoneSettings: (by) => {
      if (desktop) {
        openSystemMicrophoneSettings(by);
        return;
      }
      void call('open_microphone_settings').catch((error: unknown) => {
        console.error('Failed to open the microphone settings', error);
      });
    },
  };
};
