import { type ResourceCell } from '@musetric/utils';
import { setOffscreenCanvasSize } from '@musetric/utils/cross/offscreenCanvas';
import {
  allTrackKeys,
  type SpectrogramConfig,
  type TrackKey,
} from '../config.cross.js';
import { createBindGroupCell } from './bindGroup.js';
import { createCanvasCell } from './canvas.js';
import { createColorsCell, drawPositionByteOffset } from './colors.js';
import { createColumnsCell } from './columns.js';

export type DrawPosition = {
  baseSlot: number;
  columnPhase: number;
};

export type SpectrogramDraw = {
  run: (
    encoder: GPUCommandEncoder,
    positions: Record<TrackKey, DrawPosition>,
  ) => void;
};

export type SpectrogramDrawArg = {
  arrayView: GPUTextureView;
  fundamentalLines: Record<TrackKey, GPUBuffer>;
  verdict: GPUBuffer;
  config: SpectrogramConfig;
};

export const createSpectrogramDrawCell = (
  device: GPUDevice,
  getMarker?: () => GPUComputePassTimestampWrites | undefined,
): ResourceCell<SpectrogramDrawArg, SpectrogramDraw> => {
  const canvasCell = createCanvasCell(device);
  const colorsCell = createColorsCell(device);
  const bindGroupCell = createBindGroupCell(device);
  const columnsCell = createColumnsCell(device);
  const positionScratch = new ArrayBuffer(32);
  const ringSlots = new Uint32Array(positionScratch, 0, 4);
  const columnPhases = new Float32Array(positionScratch, 16, 4);

  return {
    get: (arg) => {
      const { arrayView, fundamentalLines, verdict, config } = arg;
      const { reference, target } = config.comparison;
      const canvas = canvasCell.get(config.canvas);
      setOffscreenCanvasSize(config.canvas, config.viewSize);
      const colors = colorsCell.get(config);
      const columns = columnsCell.get({
        width: config.viewSize.width,
        colors: colors.buffer,
        referenceLine: fundamentalLines[reference],
        targetLine: fundamentalLines[target],
      });
      const bindGroup = bindGroupCell.get({
        arrayView,
        referenceLine: fundamentalLines[reference],
        targetLine: fundamentalLines[target],
        verdict,
        lineColumns: columns.buffer,
        colors: colors.buffer,
        layout: canvas.pipeline.getBindGroupLayout(0),
      });

      return {
        run: (encoder, positions) => {
          const order = [allTrackKeys[0], allTrackKeys[1], reference, target];
          ringSlots.set(order.map((key) => positions[key].baseSlot));
          columnPhases.set(order.map((key) => positions[key].columnPhase));
          device.queue.writeBuffer(
            colors.buffer,
            drawPositionByteOffset,
            positionScratch,
          );
          const marker = getMarker?.();
          const columnsPass = encoder.beginComputePass({
            label: 'draw-columns-pass',
            timestampWrites: marker && {
              querySet: marker.querySet,
              beginningOfPassWriteIndex: marker.beginningOfPassWriteIndex,
            },
          });
          columns.dispatch(columnsPass);
          columnsPass.end();
          const targetView = canvas.context.getCurrentTexture().createView({
            label: 'draw-view',
          });
          const pass = encoder.beginRenderPass({
            label: 'draw-pass',
            colorAttachments: [
              {
                view: targetView,
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                loadOp: 'clear',
                storeOp: 'store',
              },
            ],
            timestampWrites: marker && {
              querySet: marker.querySet,
              endOfPassWriteIndex: marker.endOfPassWriteIndex,
            },
          });
          pass.setPipeline(canvas.pipeline);
          pass.setBindGroup(0, bindGroup);
          pass.draw(3);
          pass.end();
        },
      };
    },
    dispose: () => {
      canvasCell.dispose();
      bindGroupCell.dispose();
      columnsCell.dispose();
      colorsCell.dispose();
    },
  };
};
