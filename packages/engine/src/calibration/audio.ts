import { type EngineMicrophone } from '../audioSession/engineAudioSession.js';
import {
  type RecordingLatencyCalibrationInboundMethods,
  type RecordingLatencyCalibrationReady,
} from './protocol.cross.js';

export type CalibrationHandlers = Omit<
  RecordingLatencyCalibrationInboundMethods,
  'ready'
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

export type CalibrationAudio = {
  watchLevel: (
    microphone: EngineMicrophone,
    onLevel: (level: number) => void,
  ) => () => void;
  start: (start: CalibrationStart) => Promise<RunningCalibration>;
};
