import { z } from 'zod';
import { createApiRoute } from '../common/apiRoute.js';

export const itemSchema = z.file({});

export namespace get {
  export const base = createApiRoute({
    method: 'get',
    path: '/api/preview/:blobId',
    paramsSchema: z.object({ blobId: z.string() }),
    requestSchema: z.void(),
    responseSchema: z.instanceof(Uint8Array<ArrayBuffer>),
  });
  export const url = (blobId?: string) =>
    blobId !== undefined ? base.endpoint({ blobId }) : undefined;
  export type Params = z.infer<typeof base.paramsSchema>;
  export type Request = z.infer<typeof base.requestSchema>;
  export type Response = z.infer<typeof base.responseSchema>;
}
