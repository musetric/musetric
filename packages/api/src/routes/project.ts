import { z } from 'zod';
import { createApiEvent } from '../common/apiEvent.js';
import { createApiRoute } from '../common/apiRoute.js';
import type * as audio from './audio.js';
import * as preview from './preview.js';
import type * as recording from './recording.js';

export const downloadStatusSchema = z.enum([
  'processing',
  'waiting',
  'cached',
  'done',
]);

export const downloadSchema = z.object({
  label: z.string(),
  file: z.string().optional(),
  downloaded: z.number(),
  total: z.number().optional(),
  status: downloadStatusSchema.optional(),
});
export type Download = z.infer<typeof downloadSchema>;

export const processingStepStatusSchema = z.enum([
  'pending',
  'processing',
  'failed',
  'done',
]);
export type ProcessingStepStatus = z.infer<typeof processingStepStatusSchema>;

export const processingStepNameSchema = z.enum([
  'separation',
  'transcription',
  'leadPitch',
  'rhythm',
  'key',
  'chords',
]);
export type ProcessingStepName = z.infer<typeof processingStepNameSchema>;

export const processingPhaseSchema = z.enum([
  'preparing',
  'decoding',
  'loading',
  'building',
  'running',
  'saving',
]);
export type ProcessingPhase = z.infer<typeof processingPhaseSchema>;

export const processingPassSchema = z.enum(['decode', 'repair']);

export const processingWaitingReasonSchema = z.enum([
  'absent',
  'lost',
  'resting',
  'offline',
]);
export type ProcessingWaitingReason = z.infer<
  typeof processingWaitingReasonSchema
>;

export const processingWaitingSchema = z.object({
  reason: processingWaitingReasonSchema,
  attempt: z.number(),
  limit: z.number().optional(),
  download: downloadSchema.optional(),
});

export const processingStepSchema = z.object({
  status: processingStepStatusSchema,
  phase: processingPhaseSchema.optional(),
  download: downloadSchema.optional(),
  decoded: z.number().optional(),
  loaded: z.number().optional(),
  total: z.number().optional(),
  pass: processingPassSchema.optional(),
  unit: z.number().optional(),
  unitCount: z.number().optional(),
  error: z.string().optional(),
  waiting: processingWaitingSchema.optional(),
});
export type ProcessingStep = z.infer<typeof processingStepSchema>;

export const processingStepsSchema = z.object({
  separation: processingStepSchema,
  transcription: processingStepSchema,
  leadPitch: processingStepSchema,
  rhythm: processingStepSchema,
  key: processingStepSchema,
  chords: processingStepSchema,
});

export const processingSchema = z.object({
  done: z.boolean().optional(),
  steps: processingStepsSchema,
});

export const audioAnalysisSchema = z.object({
  sourceGainDb: z.number(),
  leadLoudnessDb: z.number().optional(),
  leadSpectrogramGainDb: z.number(),
  practiceGainsDb: z.object({
    lead: z.number(),
    backing: z.number(),
    instrumental: z.number(),
  }),
});

export const itemSchema = z.object({
  id: z.number(),
  name: z.string().min(3),
  sampleRate: z.number().int().positive(),
  frameCount: z.number().int().positive(),
  previewUrl: z.string().optional(),
  paused: z.boolean(),
  position: z.number().int(),
  audioAnalysis: audioAnalysisSchema.optional(),
  processing: processingSchema,
});
export type Item = z.infer<typeof itemSchema>;

export namespace list {
  export const base = createApiRoute({
    method: 'get',
    path: '/api/project/list',
    paramsSchema: z.void(),
    requestSchema: z.void(),
    responseSchema: z.array(itemSchema),
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}

export namespace get {
  export const base = createApiRoute({
    method: 'get',
    path: '/api/project/:projectId',
    paramsSchema: z.object({ projectId: z.number() }),
    requestSchema: z.void(),
    responseSchema: itemSchema,
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}

export namespace status {
  export const base = createApiRoute({
    method: 'get',
    path: '/api/project/status/stream',
    paramsSchema: z.void(),
    requestSchema: z.void(),
    responseSchema: z
      .string()
      .describe(
        'Server-Sent Events stream (text/event-stream) with JSON encoded project status updates and heartbeat events.',
      ),
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;

  export const event = createApiEvent({
    path: '/api/project/status/stream',
    schema: z.object({
      projectId: z.number(),
      processing: processingSchema,
    }),
  });
  export type Event = z.infer<typeof event.schema>;
}

export namespace realtime {
  export const base = createApiRoute({
    method: 'get',
    path: '/api/project/:projectId/realtime',
    paramsSchema: z.object({ projectId: z.coerce.number() }),
    requestSchema: z.void(),
    responseSchema: z.void(),
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;

  export type Event =
    | { type: 'project.opened'; stemBlobIds: Partial<audio.stems.Response> }
    | {
        type: 'recording.started';
        sessionId: string;
        recordingId: number;
        tempo: number;
        transpose: number;
        octave: number;
        gainDb: number;
      }
    | {
        type: 'recording.peaksChanged';
        recordingId: number;
        startPeakIndex: number;
        peaks: number[];
      }
    | {
        type: 'recording.resumed';
        sessionId: string;
        recordingId: number;
        octave: number;
        runs: { startFrame: number; frameCount: number; shift: number }[];
      }
    | {
        type: 'recording.runMoved';
        sessionId: string;
        run: number;
        startFrame: number;
        shift: number;
      }
    | {
        type: 'recording.finished';
        sessionId: string;
        unsaved: boolean;
        cut: boolean;
        held?: boolean;
      }
    | { type: 'recording.changed'; recordingId: number }
    | { type: 'recording.list'; recordings: recording.Item[] }
    | { type: 'error'; error: string }
    | { type: 'beat' };
}

export namespace create {
  export const base = createApiRoute({
    method: 'post',
    path: '/api/project/create',
    paramsSchema: z.void(),
    requestSchema: z.object({
      song: z.file(),
      name: itemSchema.shape.name,
      preview: preview.itemSchema.optional(),
    }),
    responseSchema: itemSchema,
    isMultipart: true,
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}

export namespace edit {
  export const base = createApiRoute({
    method: 'patch',
    path: '/api/project/:projectId/edit',
    paramsSchema: z.object({ projectId: z.number() }),
    requestSchema: z
      .object({
        name: itemSchema.shape.name,
        preview: preview.itemSchema,
        withoutPreview: z.boolean(),
      })
      .partial(),
    responseSchema: itemSchema,
    isMultipart: true,
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}

export namespace retry {
  export const base = createApiRoute({
    method: 'post',
    path: '/api/project/:projectId/retry',
    paramsSchema: z.object({ projectId: z.number() }),
    requestSchema: z.object({ step: processingStepNameSchema }),
    responseSchema: itemSchema,
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}

export namespace pause {
  export const base = createApiRoute({
    method: 'post',
    path: '/api/project/:projectId/pause',
    paramsSchema: z.object({ projectId: z.number() }),
    requestSchema: z.object({ paused: z.boolean() }),
    responseSchema: z.void(),
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}

export namespace remove {
  export const base = createApiRoute({
    method: 'delete',
    path: '/api/project/:projectId/remove',
    paramsSchema: z.object({ projectId: z.number() }),
    requestSchema: z.void(),
    responseSchema: z.void(),
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}
