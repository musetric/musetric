import { trackPitch } from '@musetric/spectrogram/gpu';
import { defaultSampleRate } from '@musetric/utils';
import { measureLeadPitch } from '../leadPitch/leadPitch.js';
import { getMusetricWebGpuDevice } from '../runtime/webgpuDevice.js';
import { createBrowserJobApi } from './browserJob.js';
import { floatsFromBytes, jsonBytes } from './browserShared.js';
import { type BrowserAnalyzeLeadPitchRequest } from './leadPitchApi.js';

export const analyzeLeadPitch =
  createBrowserJobApi<BrowserAnalyzeLeadPitchRequest>(
    async (request, context) => {
      const { device } = await getMusetricWebGpuDevice();
      await context.serveUnits({
        attemptId: request.attemptId,
        attemptUrl: request.attemptUrl,
        outputs: request.outputs,
        run: async (bytes) => {
          const samples = floatsFromBytes(bytes);
          const track = await trackPitch({ device, samples });
          return jsonBytes(
            measureLeadPitch({
              samples,
              sampleRate: defaultSampleRate,
              track,
            }),
          );
        },
      });
    },
  );
