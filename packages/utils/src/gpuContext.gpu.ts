import { assertDefined } from './assert.js';

export const requestGpuAdapter = async (): Promise<GPUAdapter | undefined> => {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  const adapter = await navigator.gpu?.requestAdapter(
    navigator.userAgent.includes('Windows')
      ? {}
      : { powerPreference: 'high-performance' },
  );
  return adapter ?? undefined;
};

export type GpuContext = { adapter: GPUAdapter; device: GPUDevice };

export const createGpuContext = async (
  profiling?: boolean,
): Promise<GpuContext> => {
  const adapter = assertDefined(
    await requestGpuAdapter(),
    'WebGPU adapter not available',
  );
  const device = await adapter.requestDevice({
    requiredFeatures: profiling ? ['timestamp-query'] : undefined,
    requiredLimits: {
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxComputeWorkgroupStorageSize:
        adapter.limits.maxComputeWorkgroupStorageSize,
      maxComputeWorkgroupsPerDimension:
        adapter.limits.maxComputeWorkgroupsPerDimension,
    },
  });
  return { adapter, device };
};
