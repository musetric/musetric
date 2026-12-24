import { type PretrainedConfig } from '@huggingface/transformers';
import { type InferenceSession } from 'onnxruntime-web/webgpu';
import { presentOnGpu } from './whisperStepOutputs.js';

const largestFoldedConstantBytes = 64 * 1024 * 1024;

const constantFolding = (
  adapter: GPUAdapterInfo,
): InferenceSession.SessionOptions =>
  adapter.vendor === 'apple'
    ? {
        extra: {
          optimization: {
            constant_folding_max_output_size_in_bytes:
              largestFoldedConstantBytes,
          },
        },
      }
    : {};

export type WhisperSession = {
  file: string;
  options: InferenceSession.SessionOptions;
};

export const whisperSessions = (
  config: PretrainedConfig,
  adapter: GPUAdapterInfo,
): WhisperSession[] => [
  { file: 'encoder_model_q4.onnx', options: {} },
  {
    file: 'decoder_model_merged_fp16.onnx',
    options: {
      preferredOutputLocation: presentOnGpu(config),
      ...constantFolding(adapter),
    },
  },
  {
    file: 'cross_kv_fp16.onnx',
    options: { preferredOutputLocation: 'gpu-buffer' },
  },
];
