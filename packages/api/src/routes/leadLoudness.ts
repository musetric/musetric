import { z } from 'zod';
import { createApiRoute } from '../common/apiRoute.js';

export const leadLoudnessSchema = z.object({
  blockSeconds: z.number(),
  lufs: z.array(z.number()),
});

export namespace get {
  export const base = createApiRoute({
    method: 'get',
    path: '/api/lead-loudness/project/:projectId',
    paramsSchema: z.object({
      projectId: z.number(),
    }),
    requestSchema: z.void(),
    responseSchema: leadLoudnessSchema,
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}
