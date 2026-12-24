import { requestGpuAdapter } from '@musetric/utils/gpu';

export type BootFailure = 'noWebGpu' | 'unknown';

export const readBootFailure = async (): Promise<BootFailure> => {
  try {
    return (await requestGpuAdapter()) ? 'unknown' : 'noWebGpu';
  } catch (error) {
    console.error('Failed to ask for a WebGPU adapter', error);
    return 'unknown';
  }
};
