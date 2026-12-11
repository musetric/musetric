import { z } from 'zod';

const base64Alphabet =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const base64Values = new Map(
  [...base64Alphabet].map((symbol, index) => [symbol, index]),
);

export const decodeSamples = (text: string): Float32Array => {
  const padding = (text.at(-1) === '=' ? 1 : 0) + (text.at(-2) === '=' ? 1 : 0);
  const bytes = new Uint8Array((text.length / 4) * 3 - padding);
  let byte = 0;
  for (let index = 0; index < text.length; index += 4) {
    const chunk =
      ((base64Values.get(text[index]) ?? 0) << 18) |
      ((base64Values.get(text[index + 1]) ?? 0) << 12) |
      ((base64Values.get(text[index + 2]) ?? 0) << 6) |
      (base64Values.get(text[index + 3]) ?? 0);
    for (let shift = 16; shift >= 0 && byte < bytes.length; shift -= 8) {
      bytes[byte] = (chunk >> shift) & 0xff;
      byte += 1;
    }
  }
  return new Float32Array(bytes.buffer);
};

const samplesSchema = z.string().transform(decodeSamples);

const engineSchema = z.enum(['browser', 'native']);

const protocolSchema = z.object({
  engine: engineSchema,
  commands: z.number(),
  events: z.number(),
  playheadLines: z.number(),
  loopTurns: z.number().optional(),
  underruns: z.number(),
  allocations: z.number().optional(),
  output: z.string().optional(),
});

export type ProtocolTraffic = z.infer<typeof protocolSchema>;

const latencySchema = z.object({
  engine: engineSchema,
  calibrates: z.boolean(),
  sampleRate: z.number(),
  latencySource: z.string(),
  latencyDevicePairKey: z.string().optional(),
  reportedOutputFrameCount: z.number(),
  outputFrameCount: z.number(),
  recordingFrameCount: z.number(),
  timedRoundTripFrameCount: z.number().optional(),
  inputLabel: z.string().optional(),
  outputLabel: z.string().optional(),
  outputKind: z.string(),
});

export type PageLatency = z.infer<typeof latencySchema>;

export const calibrationSchema = z.object({
  calibrated: z.boolean(),
  error: z.string().optional(),
  latency: latencySchema,
});

const capturedSchema = z.object({
  sampleRate: z.number(),
  samples: samplesSchema,
  chunks: z.array(z.tuple([z.number(), z.number()])),
});

export const timingRunSchema = z.object({
  sampleRate: z.number(),
  tempo: z.number(),
  startFrame: z.number(),
  beatFrames: z.array(z.number()),
  playhead: z.array(z.tuple([z.number(), z.number(), z.number()])),
  captured: capturedSchema,
  unheard: z.string().optional(),
  take: z
    .object({
      firstFrame: z.number(),
      samples: samplesSchema,
      endFrame: z.number().optional(),
      cursorAtStop: z
        .object({
          epochMs: z.number(),
          frame: z.number(),
          restFrame: z.number(),
        })
        .optional(),
    })
    .optional(),
  stop: z
    .object({ stopEpochMs: z.number(), captured: capturedSchema })
    .optional(),
  latency: latencySchema,
  latencyDuring: latencySchema.optional(),
  protocol: protocolSchema,
});

export type TimingRun = z.infer<typeof timingRunSchema>;

const edgeSchema = z.object({
  startedAt: z.number(),
  playheadFrame: z.number(),
  renderedAt: z.number(),
  pitchEdge: z.number(),
  energyEdge: z.number(),
  writtenEnd: z.number(),
  level: z.number(),
});

export const delayRunSchema = z.object({
  sampleRate: z.number(),
  view: z.enum(['notes', 'spectrum']),
  startedAt: z.number(),
  stoppedAt: z.number(),
  arrivals: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])),
  edges: z.array(edgeSchema),
  latency: latencySchema,
  latencyDuring: latencySchema.optional(),
});

export type DelayRun = z.infer<typeof delayRunSchema>;

export const cursorRunSchema = z.object({
  sampleRate: z.number(),
  frameCount: z.number(),
  frames: z.array(z.tuple([z.number(), z.number(), z.number()])),
  events: z.array(
    z.tuple([
      z.number(),
      z.enum([
        'play',
        'stop',
        'seek',
        'playSeek',
        'dragStart',
        'dragEnd',
        'loopStart',
        'loopEnd',
      ]),
      z.number(),
    ]),
  ),
  storeChanges: z.array(z.number()),
  buffering: z.array(z.tuple([z.number(), z.number()])).default([]),
  drawn: z.array(z.tuple([z.number(), z.number(), z.number()])).default([]),
  writes: z.array(z.tuple([z.number(), z.number()])).default([]),
  loop: z.object({ fromFrame: z.number(), toFrame: z.number() }),
  protocol: protocolSchema,
});

export type CursorRun = z.infer<typeof cursorRunSchema>;

export const failureRunSchema = z.object({
  fault: z.enum(['caught', 'uncaught']),
  sampleRate: z.number(),
  failedMs: z.number().optional(),
  stoppedMs: z.number().optional(),
  takeEndedMs: z.number().optional(),
  noticeMs: z.number().optional(),
  sentFrameCount: z.number(),
  hostFrameCount: z.number(),
  cursorDriftFrames: z.number(),
  protocol: protocolSchema,
});

export type FailureRun = z.infer<typeof failureRunSchema>;

const playerMomentSchema = z.tuple([
  z.number(),
  z.number(),
  z.number(),
  z.string(),
  z.string(),
]);

export const triesRunSchema = z.object({
  sampleRate: z.number(),
  latencySource: z.string().optional(),
  calibrationSkipped: z.boolean().optional(),
  fromFrame: z.number(),
  toFrame: z.number(),
  asked: z.number(),
  tries: z.array(
    z.object({
      number: z.number(),
      startFrame: z.number(),
      frameCount: z.number(),
      endedMs: z.number(),
    }),
  ),
  failed: z.string().optional(),
  playingAtInsert: z.boolean().optional(),
  inserted: z.boolean().optional(),
  insertMs: z.number().optional(),
  afterInsert: z.array(playerMomentSchema),
  stopError: z.string().optional(),
  replayError: z.string().optional(),
  replay: z.array(playerMomentSchema),
  piecesError: z.string().optional(),
  pieces: z.array(
    z.object({
      songStartFrame: z.number(),
      frameCount: z.number(),
      tempo: z.number(),
    }),
  ),
  reopenError: z.string().optional(),
  reopened: z.array(playerMomentSchema).default([]),
  reopenReplayError: z.string().optional(),
  reopenReplay: z.array(playerMomentSchema).default([]),
  protocol: protocolSchema,
});

export type TriesRun = z.infer<typeof triesRunSchema>;

export const playsRunSchema = z.object({
  sampleRate: z.number(),
  plays: z.array(
    z.object({
      gapMs: z.number(),
      clickedAt: z.number().optional(),
      playingAt: z.number().optional(),
      movedAt: z.number().optional(),
    }),
  ),
  protocol: protocolSchema,
});

export type PlaysRun = z.infer<typeof playsRunSchema>;

const callbackTimesSchema = z.array(z.tuple([z.number(), z.number()]));

export const loadRunSchema = z.object({
  sampleRate: z.number(),
  fromFrame: z.number(),
  toFrame: z.number(),
  tempo: z.number(),
  semitones: z.number(),
  voiceOctave: z.number(),
  seededFrames: z.array(z.number()),
  takesInLoop: z.array(
    z.object({ songStartFrame: z.number(), frameCount: z.number() }),
  ),
  recordingVolume: z.number(),
  readings: z.array(
    z.object({
      kind: z.enum(['start', 'middle', 'turn']),
      at: z.number(),
      position: z.number(),
      longestCallbackMicros: z.number(),
      underruns: z.number(),
    }),
  ),
  callbackTimesFirst: callbackTimesSchema,
  callbackTimesLast: callbackTimesSchema,
  protocol: protocolSchema,
});

export type LoadRun = z.infer<typeof loadRunSchema>;

export const recoveryRunSchema = z.object({
  player: z.string(),
  sampleRate: z.number(),
  playedFrames: z.number(),
});

export const seekRunSchema = z.object({
  sampleRate: z.number(),
  frameCount: z.number(),
  seeks: z.array(z.tuple([z.number(), z.number()])),
  decoys: z.array(z.tuple([z.number(), z.number()])).default([]),
  buffering: z.array(z.tuple([z.number(), z.number()])),
  endedAt: z.number(),
  protocol: protocolSchema,
  requests: z.array(
    z.object({
      stem: z.enum(['lead', 'backing', 'instrumental']),
      sentAt: z.number(),
      endedAt: z.number().optional(),
      failed: z.boolean(),
    }),
  ),
});

export type SeekRun = z.infer<typeof seekRunSchema>;

export const browserCaptureSchema = z.object({
  sampleRate: z.number(),
  label: z.string(),
  settings: z.record(z.string(), z.unknown()),
  samples: samplesSchema,
});

export const soundTakeSchema = z.object({
  sampleRate: z.number(),
  firstFrame: z.number(),
  samples: samplesSchema,
  latency: latencySchema,
});

const screenBoxSchema = z.object({
  left: z.number(),
  top: z.number(),
  width: z.number(),
  height: z.number(),
});

export const frameRunSchema = z.object({
  view: z.enum(['notes', 'spectrum']),
  cycle: z.number(),
  sampleRate: z.number(),
  frameCount: z.number(),
  playedAt: z.number(),
  swipeStartedAt: z.number(),
  held: z.array(z.tuple([z.number(), z.number()])),
  frames: z.array(
    z.object({
      startedAt: z.number(),
      submittedAt: z.number(),
      doneAt: z.number(),
      playing: z.boolean(),
      playheadFrame: z.number(),
      metrics: z.record(z.string(), z.number()),
    }),
  ),
  boxes: z.object({
    spectrogram: screenBoxSchema,
    ruler: screenBoxSchema,
    rail: screenBoxSchema,
  }),
  screens: z.array(
    z.object({
      name: z.string(),
      progress: z.number(),
      reference: z.string(),
      referenceFrame: z.number(),
    }),
  ),
  control: z
    .object({
      base: z.string(),
      baseFrame: z.number(),
      reference: z.string(),
      frame: z.number(),
    })
    .optional(),
});

export type FrameRun = z.infer<typeof frameRunSchema>;

const monitoringStatusSchema = z.object({
  status: z.string(),
  delayMs: z.number().optional(),
  reason: z.string().optional(),
  refusal: z
    .object({
      kind: z.string(),
      output: z.string().optional(),
      delayMs: z.number().optional(),
      mostMs: z.number().optional(),
      reason: z.string().optional(),
    })
    .optional(),
});

export type MonitoringStatus = z.infer<typeof monitoringStatusSchema>;

const heardLevelSchema = z.object({
  peak: z.number(),
  rms: z.number(),
  frames: z.number(),
});

export const monitorRunSchema = z.object({
  sampleRate: z.number(),
  level: z.number(),
  route: z.string().optional(),
  opened: monitoringStatusSchema,
  openMs: z.number(),
  stalledAtMs: z.number().optional(),
  ended: monitoringStatusSchema,
  windows: z.array(
    z.object({
      atMs: z.number(),
      delayMs: z.number().optional(),
      muted: monitoringStatusSchema.shape.refusal,
      reopenings: z.number(),
      silences: z.number(),
      longestSilenceMs: z.number(),
      input: heardLevelSchema,
      mixed: heardLevelSchema,
      playedFrames: z.number(),
      gaps: z.number(),
      drops: z.number(),
      droppedFrames: z.number(),
      brokenFrames: z.number(),
      longCalls: z.number(),
    }),
  ),
});

export type MonitorRun = z.infer<typeof monitorRunSchema>;
