import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type MonitoringOutput } from '../calls.js';
import { formatLatency } from '../report.js';
import { calibrationSchema, type PageLatency } from '../runs.js';
import { type MeasureDevice } from './device.js';
import { openMeasurePage } from './page.js';

export type MeasureOutput = {
  path: (name: string) => string;
  write: (name: string, text: string) => void;
  read: (name: string) => string;
};

export const createOutput = (outDir: string): MeasureOutput => {
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
  }
  return {
    path: (name) => resolve(outDir, name),
    write: (name, text) => {
      writeFileSync(resolve(outDir, name), text);
    },
    read: (name) => readFileSync(resolve(outDir, name), 'utf8'),
  };
};

export type MeasureCommand =
  | 'timing'
  | 'delay'
  | 'sound'
  | 'cursor'
  | 'failure'
  | 'seek'
  | 'frame'
  | 'gestures'
  | 'presses'
  | 'tries'
  | 'plays'
  | 'load'
  | 'answers'
  | 'monitor'
  | 'voice'
  | 'speaker'
  | 'cleaning';

export type MeasureRequest = {
  command: MeasureCommand;
  device: MeasureDevice;
  outDir: string;
  reanalyze: boolean;
  summaryOnly: boolean;
  calibrate: boolean;
  takeOnly: boolean;
  noSignal: boolean;
  estimate: boolean;
  unheard: boolean;
  over: boolean;
  seconds: number;
  cycles: number;
  seeks: number;
  seed: number;
  doubleMs: number;
  tempos: number[];
  gaps: number[];
  forget: boolean;
  startSeconds: number;
  takeSeconds: number;
  loopSeconds: number;
  turns: number;
  semitones: number;
  octave: number;
  takes: number;
  volumeDb: number;
  signal?: string;
  record: boolean;
  level: number;
  route?: MonitoringOutput;
  mostDelayMs?: number;
  stallSeconds?: number;
  stallMs: number;
  keep: boolean;
  plug: boolean;
};

export const openCalibratedPage = async (request: MeasureRequest) => {
  const page = await openMeasurePage(request.device);
  try {
    if (request.calibrate) {
      console.log(
        'Calibrating the setup with the app check, which plays its clicks aloud',
      );
      const calibration = calibrationSchema.parse(
        JSON.parse(await page.callText({ name: 'calibrate' })),
      );
      if (!calibration.calibrated) {
        throw new Error(
          `The calibration failed: ${calibration.error ?? 'unknown'}`,
        );
      }
      if (!request.summaryOnly) console.log(formatLatency(calibration.latency));
      return page;
    }
    const latency = calibrationSchema.shape.latency.parse(
      JSON.parse(await page.callText({ name: 'latency' })),
    );
    if (latency.latencySource !== 'calibrated' && latency.calibrates) {
      if (!request.estimate) {
        throw new Error(
          'This setup has no stored calibration: run the command once with --calibrate, which plays aloud',
        );
      }
      if (!request.summaryOnly) {
        console.log(
          `No stored calibration: every delay below rests on the latency ${latency.latencySource}`,
        );
      }
    }
    if (!request.summaryOnly) console.log(formatLatency(latency));
    return page;
  } catch (error) {
    page.close();
    throw error;
  }
};

export const formatSetup = (latency: PageLatency) =>
  `Setup: ${formatLatency(latency)}.`;
