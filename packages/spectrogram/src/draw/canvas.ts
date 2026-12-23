import { assertDefined, createResourceCell } from '@musetric/utils';
import { createPipeline } from './pipeline.js';

export type CanvasState = {
  context: GPUCanvasContext;
  pipeline: GPURenderPipeline;
  layout: GPUBindGroupLayout;
};
export const createCanvasCell = (device: GPUDevice) =>
  createResourceCell({
    create: (canvas: OffscreenCanvas): CanvasState => {
      const context = assertDefined(
        canvas.getContext('webgpu'),
        'WebGPU context not available on the canvas',
      );
      const pipeline = createPipeline(device, context);

      return {
        context,
        pipeline,
        layout: pipeline.getBindGroupLayout(0),
      };
    },
    dispose: () => undefined,
    equals: (current, next) => current === next,
  });
