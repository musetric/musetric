import { type EngineMicrophone } from '../audioSession/engineAudioSession.js';
import {
  type ClickRoundStart,
  type RecordingLatencyCalibrationInboundMethods,
  type RecordingLatencyCalibrationReady,
} from './protocol.cross.js';

export type CalibrationHandlers = Omit<
  RecordingLatencyCalibrationInboundMethods,
  'ready' | 'roundBegan' | 'roundOver'
>;

export type ClickRoundHandlers = Pick<
  RecordingLatencyCalibrationInboundMethods,
  'roundBegan' | 'roundOver' | 'failed'
>;

export type CalibrationStart = {
  microphone: EngineMicrophone;
  searchOffsetFrameCount: number;
  handlers: CalibrationHandlers;
};

export type RunningCalibration = {
  plan: RecordingLatencyCalibrationReady;
  release: () => void;
};

export type RunningClickRound = {
  release: () => void;
};

export type CalibrationAudio = {
  watchLevel: (
    microphone: EngineMicrophone,
    onLevel: (level: number) => void,
  ) => () => void;
  start: (start: CalibrationStart) => Promise<RunningCalibration>;
  startRound: (
    start: ClickRoundStart,
    handlers: ClickRoundHandlers,
  ) => Promise<RunningClickRound>;
};
