import { type ResourceCell } from '@musetric/utils';
import { setOffscreenCanvasSize } from '@musetric/utils/cross/offscreenCanvas';
import { type ExtSpectrogramConfig } from '../common/extConfig.js';
import { allTrackKeys, type TrackKey } from '../config.cross.js';
import { createBindGroupCell } from './bindGroup.js';
import { createCanvasCell } from './canvas.js';
import { createStateColors, drawPositionByteOffset } from './colors.js';
import { createColumnsCell } from './columns.js';
import { getLitColumns } from './litColumns.js';

export type DrawPosition = {
  baseColumn: number;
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
  config: ExtSpectrogramConfig;
};

export const createSpectrogramDrawCell = (
  device: GPUDevice,
  getMarker?: () => GPUComputePassTimestampWrites | undefined,
): ResourceCell<SpectrogramDrawArg, SpectrogramDraw> => {
  const canvasCell = createCanvasCell(device);
  const colors = createStateColors(device);
  const bindGroupCell = createBindGroupCell(device);
  const columnsCell = createColumnsCell(device);
  const positionScratch = new ArrayBuffer(48);
  const ringSlots = new Uint32Array(positionScratch, 0, 4);
  const columnPhases = new Float32Array(positionScratch, 16, 4);
  const litColumns = new Float32Array(positionScratch, 32, 4);

  return {
    get: (arg) => {
      const { arrayView, fundamentalLines, verdict, config } = arg;
      const { reference, target } = config.comparison;
      const canvas = canvasCell.get(config.canvas);
      setOffscreenCanvasSize(config.canvas, config.viewSize);
      colors.write(config);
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
        layout: canvas.layout,
      });

      return {
        run: (encoder, positions) => {
          const order = [allTrackKeys[0], allTrackKeys[1], reference, target];
          ringSlots.set(order.map((key) => positions[key].baseSlot));
          columnPhases.set(order.map((key) => positions[key].columnPhase));
          litColumns.set(getLitColumns(config, positions[allTrackKeys[0]]));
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
      colors.dispose();
    },
  };
};
