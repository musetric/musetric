import { z } from 'zod';
import { createApiRoute } from '../common/apiRoute.js';

export const levelSchema = z.enum(['info', 'warn', 'error']);
export type Level = z.infer<typeof levelSchema>;

export const lineSchema = z.object({
  at: z.number(),
  level: levelSchema,
  text: z.string(),
});
export type Line = z.infer<typeof lineSchema>;

export namespace write {
  export const base = createApiRoute({
    method: 'post',
    path: '/api/log',
    paramsSchema: z.void(),
    requestSchema: z.object({
      source: z.string(),
      lines: z.array(lineSchema),
    }),
    responseSchema: z.void(),
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}

export namespace read {
  export const base = createApiRoute({
    method: 'get',
    path: '/api/log',
    paramsSchema: z.void(),
    requestSchema: z.void(),
    responseSchema: z.string(),
  });
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}
