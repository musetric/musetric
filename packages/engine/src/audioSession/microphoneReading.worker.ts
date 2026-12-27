import { type PageTimeAnswer } from '../common/pageTime.cross.js';
import { createPageTime } from '../common/pageTime.worker.js';
import {
  type microphoneReaderChannel,
  type MicrophoneReaderOpen,
} from './microphoneReader.cross.js';
import { type HeardClock, timedChunksChannel } from './protocol.cross.js';
import { createChunkPusher } from './timedChunkPusher.cross.js';

const readMono = (data: AudioData) => {
  const samples = new Float32Array(data.numberOfFrames);
  if (data.numberOfChannels === 1) {
    data.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
    return samples;
  }
  const plane = new Float32Array(data.numberOfFrames);
  for (
    let planeIndex = 0;
    planeIndex < data.numberOfChannels;
    planeIndex += 1
  ) {
    data.copyTo(plane, { planeIndex, format: 'f32-planar' });
    for (let index = 0; index < plane.length; index += 1) {
      samples[index] += plane[index] / data.numberOfChannels;
    }
  }
  return samples;
};

const stampAheadMs = 50;

const isCapturedSince = (startedMs: number, stampMs: number) =>
  stampMs >= startedMs && stampMs <= performance.now() + stampAheadMs;

type ReaderPort = Pick<
  ReturnType<typeof microphoneReaderChannel.inbound<MessagePort>>,
  'methods'
>;

export type MicrophoneReading = {
  tellPageTime: (answer: PageTimeAnswer) => void;
  setClock: (clock: HeardClock) => void;
  close: () => Promise<void>;
};

export const createMicrophoneReading = (
  port: ReaderPort,
  options: MicrophoneReaderOpen,
): MicrophoneReading => {
  const { readable, chunks, contextSampleRate } = options;
  const reader = readable.getReader();
  const player = timedChunksChannel.outbound(chunks);
  let heardClock: HeardClock | undefined = undefined;
  let told = false;
  const pageTime = createPageTime(
    () => performance.now(),
    (askedAt) => {
      port.methods.askPageTime({ askedAt });
    },
  );
  const pusher = createChunkPusher({
    contextSampleRate,
    readClock: () => heardClock,
    play: player.methods.push,
    now: pageTime.now,
  });

  const take = (data: AudioData) => {
    const chunk = {
      startMs: pageTime.of(data.timestamp / 1000),
      sampleRate: data.sampleRate,
      samples: readMono(data),
    };
    port.methods.captured(chunk);
    pusher.push(chunk);
    const frameCount = pusher.getRoundTripFrameCount();
    if (!told && frameCount !== undefined) {
      told = true;
      port.methods.roundTrip({ frameCount });
    }
  };

  const read = async () => {
    await pageTime.whenKnown();
    const startedMs = performance.now();
    for (
      let result = await reader.read();
      !result.done;
      result = await reader.read()
    ) {
      const data = result.value;
      if (isCapturedSince(startedMs, data.timestamp / 1000)) {
        take(data);
      }
      data.close();
    }
  };

  void read().catch((error: unknown) => {
    port.methods.failed({
      reason: error instanceof Error ? error.message : String(error),
    });
  });

  return {
    tellPageTime: pageTime.tell,
    setClock: (clock) => {
      heardClock = clock;
    },
    close: async () => reader.cancel(),
  };
};
