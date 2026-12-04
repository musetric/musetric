import { type NativeCapture } from './nativeCapture.js';
import { decodeNativeChunk } from './nativeChunk.js';
import { type CapturedChunkListener } from './timedMicrophone.js';

export type MeasureCapture = {
  open: (sampleRate: number) => Promise<() => void>;
  receive: (buffer: ArrayBuffer) => void;
};

export const createMeasureCapture = (
  capture: NativeCapture,
  onCaptured: CapturedChunkListener,
): MeasureCapture => {
  let session: number | undefined = undefined;
  let clockOffsetMs = 0;
  const receive = (buffer: ArrayBuffer) => {
    const decoded = decodeNativeChunk(buffer, clockOffsetMs);
    if (session === undefined || decoded.session !== session) {
      return;
    }
    onCaptured({
      ...decoded.chunk,
      samples: decoded.chunk.samples.slice(),
    });
  };
  return {
    receive,
    open: async (sampleRate) => {
      if (session !== undefined) {
        throw new Error('The measure capture is open already');
      }
      clockOffsetMs = await capture.readClockOffset();
      const started = await capture.start({ sampleRate }, receive);
      session = started.session;
      return () => {
        session = undefined;
        capture.stop().catch((error: unknown) => {
          console.error('The measure capture did not stop', error);
        });
      };
    },
  };
};
