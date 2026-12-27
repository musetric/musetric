import { type CalibrationAudio } from '../calibration/audio.js';
import { type NativeBridge } from './bridge.js';

const report = (what: string) => (error: unknown) => {
  console.error(`The native engine did not ${what}`, error);
};

export const createNativeCalibration = (
  bridge: NativeBridge,
): CalibrationAudio => ({
  watchLevel: (_microphone, onLevel) => {
    const unlisten = bridge.listen((event) => {
      if (event.type === 'inputLevel') {
        onLevel(event.level);
      }
    });
    bridge.watchInputLevel(true).catch(report('watch the input'));
    return () => {
      unlisten();
      bridge.watchInputLevel(false).catch(report('stop watching the input'));
    };
  },
  start: async (calibration) => {
    const { searchOffsetFrameCount, handlers } = calibration;
    const unlisten = bridge.listen((event) => {
      if (event.type !== 'calibration') {
        return;
      }
      const { notice } = event;
      if (notice.kind === 'level') {
        handlers.level(notice);
      } else if (notice.kind === 'heard') {
        handlers.heard(notice);
      } else if (notice.kind === 'closed') {
        handlers.closed(notice);
      } else if (notice.kind === 'done') {
        handlers.done(notice);
      } else if (notice.kind === 'failed') {
        handlers.failed({ message: notice.reason });
      }
    });
    try {
      const plan = await bridge.calibrate(searchOffsetFrameCount);
      return {
        plan,
        release: () => {
          unlisten();
          bridge.stopCalibration().catch(report('stop the calibration'));
        },
      };
    } catch (error) {
      unlisten();
      throw error;
    }
  },
  startRound: async (start, handlers) => {
    const { gapFrameCount, leadFrameCount, heard } = start;
    const unlisten = bridge.listen((event) => {
      if (event.type !== 'calibration') {
        return;
      }
      const { notice } = event;
      if (notice.kind === 'beat') {
        handlers.beat(notice);
      } else if (notice.kind === 'failed') {
        handlers.failed({ message: notice.reason });
      }
    });
    const release = () => {
      unlisten();
      bridge.stopCalibration().catch(report('stop the round of clicks'));
    };
    try {
      await bridge.startClickRound({
        gapFrames: gapFrameCount,
        leadFrames: leadFrameCount,
        heard,
      });
    } catch (error) {
      release();
      throw error;
    }
    return {
      lay: (gap) => {
        bridge.layClickRound(gap).catch(report('lay the heard click'));
      },
      release,
    };
  },
});
