import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type OutputClockReading } from '../audioOutput/publishedReading.js';
import { toEpochMs } from '../common/epochTime.cross.js';
import { microphoneReaderChannel } from './microphoneReader.cross.js';
import microphoneReaderWorkerUrl from './microphoneReader.worker.ts?worker&url';
import { type CapturedChunk } from './timedChunkPusher.cross.js';

export type MicrophoneReaderOptions = {
  readable: ReadableStream<AudioData>;
  chunks: MessagePort;
  contextSampleRate: number;
  outputClock: EngineOutputClock;
  onCaptured: (chunk: CapturedChunk) => void;
};

export type MicrophoneReader = {
  getRoundTripFrameCount: () => number | undefined;
  close: () => void;
};

export const openMicrophoneReader = (
  options: MicrophoneReaderOptions,
): MicrophoneReader => {
  const { readable, chunks, contextSampleRate, outputClock, onCaptured } =
    options;
  const port = microphoneReaderChannel.outbound(
    new Worker(microphoneReaderWorkerUrl, { type: 'module' }),
  );
  let roundTripFrameCount: number | undefined = undefined;
  let closed = false;
  let unsubscribe: (() => void) | undefined = undefined;

  const tellClock = (reading: OutputClockReading) => {
    port.methods.setClock({
      renderAhead: reading.renderAhead,
      heardOffset: toEpochMs(0) / 1000 + reading.clockOffset,
    });
  };

  port.bindHandlers({
    askPageTime: (message) => {
      port.methods.tellPageTime({
        askedAt: message.askedAt,
        pageMs: performance.now(),
      });
    },
    captured: (chunk) => {
      if (!closed) {
        onCaptured(chunk);
      }
    },
    roundTrip: (message) => {
      roundTripFrameCount = message.frameCount;
    },
    failed: (message) => {
      console.error('Failed to read the microphone', message.reason);
    },
  });
  port.methods.open({ readable, chunks, contextSampleRate });
  void outputClock.whenSettled().then(() => {
    if (closed) {
      return;
    }
    const reading = outputClock.read();
    if (reading) {
      tellClock(reading);
    }
    unsubscribe = outputClock.subscribe(tellClock);
  });

  return {
    getRoundTripFrameCount: () => roundTripFrameCount,
    close: () => {
      closed = true;
      unsubscribe?.();
      port.methods.close();
    },
  };
};
