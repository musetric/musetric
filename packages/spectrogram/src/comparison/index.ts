import { createResourceCell, type ResourceCell } from '@musetric/utils';
import { computeBufferEntries } from '../common/computeBufferEntries.js';
import { spectrogramConfigFieldEqual } from '../common/configFieldEqual.js';
import { createDynamicUniformParams } from '../common/dynamicUniform.js';
import { type ExtSpectrogramConfig } from '../common/extConfig.js';
import { getTimePrice } from '../lineDistance.cross.js';
import { pitchStepSeconds } from '../pitchLine.js';
import { colorShader } from './color.wgsl.js';

const workgroupSize = 64;
const paramsByteLength = 40;
const maxColorWindow = 128;

export type SpectrogramComparisonColorArg = {
  config: ExtSpectrogramConfig;
  referenceLine: GPUBuffer;
  targetLine: GPUBuffer;
};

export type ComparisonColorDispatchArg = {
  referenceBaseSlot: number;
  targetBaseSlot: number;
};

export type SpectrogramComparisonColor = {
  verdictBuffer: GPUBuffer;
  dispatch: (
    pass: GPUComputePassEncoder,
    arg: ComparisonColorDispatchArg,
  ) => void;
};

type ComparisonColorState = {
  distanceBuffer: GPUBuffer;
  verdictBuffer: GPUBuffer;
  params: ReturnType<typeof createDynamicUniformParams>;
  bindGroup: GPUBindGroup;
  windowCount: number;
  colorWindowLeft: number;
  colorWindowRight: number;
  colorFalloffSigma: number;
  stepColumns: number;
  centsPerStep: number;
  reachSteps: number;
  apartWeight: number;
};

export const createSpectrogramComparisonColorCell = (
  device: GPUDevice,
): ResourceCell<SpectrogramComparisonColorArg, SpectrogramComparisonColor> => {
  const module = device.createShaderModule({
    label: 'comparison-color-shader',
    code: colorShader,
  });
  const bindGroupLayout = device.createBindGroupLayout({
    label: 'comparison-color-bind-group-layout',
    entries: computeBufferEntries([
      'read-only-storage',
      'read-only-storage',
      'storage',
      'storage',
      'dynamic-uniform',
    ]),
  });
  const pipelineLayout = device.createPipelineLayout({
    label: 'comparison-color-pipeline-layout',
    bindGroupLayouts: [bindGroupLayout],
  });
  const pipelines = ['measure', 'colorize'].map((entryPoint) =>
    device.createComputePipeline({
      label: `comparison-${entryPoint}-pipeline`,
      layout: pipelineLayout,
      compute: { module, entryPoint },
    }),
  );

  const stateCell = createResourceCell({
    create: (arg: SpectrogramComparisonColorArg): ComparisonColorState => {
      const { config, referenceLine, targetLine } = arg;
      const { windowCount } = config;
      const secondsPerColumn = config.columnStep / config.sampleRate;
      const toColumns = (seconds: number) => seconds / secondsPerColumn;
      const colorWindowLeft = Math.min(
        maxColorWindow,
        Math.max(
          0,
          Math.ceil(toColumns(config.comparison.colorWindowLeftSeconds)),
        ),
      );
      const colorWindowRight = Math.min(
        maxColorWindow,
        Math.max(
          0,
          Math.ceil(toColumns(config.comparison.colorWindowRightSeconds)),
        ),
      );
      const colorFalloffSigma = Math.max(
        0.0001,
        toColumns(config.comparison.colorFalloffSigmaSeconds),
      );

      const { centsPerSecond, reachSeconds, apartWeight } = getTimePrice(
        config.comparison,
      );
      const stepColumns = Math.max(1, Math.round(toColumns(pitchStepSeconds)));
      const stepSeconds = stepColumns * secondsPerColumn;

      const distanceBuffer = device.createBuffer({
        label: 'comparison-color-distance-buffer',
        size: Math.max(1, windowCount) * Float32Array.BYTES_PER_ELEMENT,
        usage: GPUBufferUsage.STORAGE,
      });
      const verdictBuffer = device.createBuffer({
        label: 'comparison-color-verdict-buffer',
        size: Math.max(1, windowCount) * 2 * Float32Array.BYTES_PER_ELEMENT,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const params = createDynamicUniformParams(device, {
        label: 'comparison-color-params-buffer',
        byteLength: paramsByteLength,
        capacity: windowCount,
      });
      const bindGroup = device.createBindGroup({
        label: 'comparison-color-bind-group',
        layout: bindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: referenceLine } },
          { binding: 1, resource: { buffer: targetLine } },
          { binding: 2, resource: { buffer: distanceBuffer } },
          { binding: 3, resource: { buffer: verdictBuffer } },
          {
            binding: 4,
            resource: { buffer: params.buffer, size: params.byteLength },
          },
        ],
      });

      return {
        distanceBuffer,
        verdictBuffer,
        params,
        bindGroup,
        windowCount,
        colorWindowLeft,
        colorWindowRight,
        colorFalloffSigma,
        stepColumns,
        centsPerStep: centsPerSecond * stepSeconds,
        reachSteps: Math.round(reachSeconds / stepSeconds),
        apartWeight,
      };
    },
    dispose: (state) => {
      state.params.destroy();
      state.distanceBuffer.destroy();
      state.verdictBuffer.destroy();
    },
    equals: (current, next) =>
      current.referenceLine === next.referenceLine &&
      current.targetLine === next.targetLine &&
      current.config.windowCount === next.config.windowCount &&
      current.config.columnStep === next.config.columnStep &&
      current.config.sampleRate === next.config.sampleRate &&
      spectrogramConfigFieldEqual.comparison(
        current.config.comparison,
        next.config.comparison,
      ),
  });

  return {
    get: (arg) => {
      const state = stateCell.get(arg);
      return {
        verdictBuffer: state.verdictBuffer,
        dispatch: (pass, dispatchArg) => {
          const { referenceBaseSlot, targetBaseSlot } = dispatchArg;
          const byteOffset = state.params.write((view) => {
            view.setUint32(0, state.windowCount, true);
            view.setUint32(4, referenceBaseSlot, true);
            view.setUint32(8, targetBaseSlot, true);
            view.setUint32(12, state.colorWindowLeft, true);
            view.setUint32(16, state.colorWindowRight, true);
            view.setFloat32(20, state.colorFalloffSigma, true);
            view.setUint32(24, state.stepColumns, true);
            view.setFloat32(28, state.centsPerStep, true);
            view.setUint32(32, state.reachSteps, true);
            view.setFloat32(36, state.apartWeight, true);
          });
          pass.setBindGroup(0, state.bindGroup, [byteOffset]);
          for (const pipeline of pipelines) {
            pass.setPipeline(pipeline);
            pass.dispatchWorkgroups(
              Math.ceil(state.windowCount / workgroupSize),
            );
          }
        },
      };
    },
    dispose: () => {
      stateCell.dispose();
    },
  };
};
