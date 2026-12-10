import { type InvokeArgs } from '@tauri-apps/api/core';
import { z } from 'zod';
import {
  type MonitoringBridge,
  type MonitoringChange,
} from '../monitoring/protocol.js';

const refusalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('output'),
    output: z.enum(['speaker', 'wired', 'usb', 'bluetooth', 'hdmi', 'other']),
  }),
  z.object({ kind: z.literal('unknownOutput') }),
  z.object({
    kind: z.literal('late'),
    delayMs: z.number(),
    mostMs: z.number(),
  }),
  z.object({ kind: z.literal('untimed') }),
  z.object({ kind: z.literal('failed'), reason: z.string() }),
]);

const openingSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('heard'),
    deviceId: z.string(),
    delayMs: z.number(),
  }),
  z.object({ kind: z.literal('muted'), refusal: refusalSchema }),
  z.object({ kind: z.literal('refused'), refusal: refusalSchema }),
]);

const measuredVoiceSchema = z.object({
  loudnessDb: z.number(),
  truePeakDb: z.number(),
  sungSeconds: z.number(),
  heardSeconds: z.number(),
  lostFrames: z.number(),
});

export const monitoringSchema = z.object({
  type: z.literal('monitoring'),
  opening: z.number(),
  delayMs: z.number().optional(),
  muted: refusalSchema.optional(),
});

export const monitoringLostSchema = z.object({
  type: z.literal('monitoringLost'),
  opening: z.number(),
  reason: z.string(),
});

type Event = { type: string };

const isMonitoringChange = (event: Event): event is MonitoringChange =>
  event.type === 'monitoring' || event.type === 'monitoringLost';

type Request = (command: string, args?: InvokeArgs) => Promise<unknown>;

export const createMonitoringBridge = (
  request: Request,
  listen: (listener: (event: Event) => void) => () => void,
  listenEngineOpened: MonitoringBridge['listenEngineOpened'],
): MonitoringBridge => ({
  openMonitoring: async (deviceId, phone, opening, outputCorrectionFrames) =>
    openingSchema.parse(
      await request('open_monitoring', {
        voice: { deviceId, phone, opening, outputCorrectionFrames },
      }),
    ),
  closeMonitoring: async () => {
    await request('close_monitoring');
  },
  setMonitorLevel: async (level) => {
    await request('set_monitor_level', { level });
  },
  setMonitorReverb: async (level) => {
    await request('set_monitor_reverb', { level });
  },
  startVoiceLoudness: async () => {
    await request('start_voice_loudness');
  },
  finishVoiceLoudness: async () =>
    measuredVoiceSchema.parse(await request('finish_voice_loudness')),
  listenMonitoring: (listener) =>
    listen((event) => {
      if (isMonitoringChange(event)) {
        listener(event);
      }
    }),
  listenEngineOpened,
});
