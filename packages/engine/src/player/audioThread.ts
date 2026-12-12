import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type AudioThreadInput, createWorkletInput } from './input.js';
import playerWorkletUrl from './player.worklet.ts?worker&url';
import {
  type PlayerPort,
  type PlayerPortChannel,
  playerProcessorName,
} from './protocol.cross.js';
import { type CompileStretch } from './stretchModule.js';
import { limitWorkletStart } from './workletStart.js';

export type PlayerAudioThread = {
  sampleRate: number;
  port: PlayerPort;
  createChannel: () => PlayerPortChannel;
  stretchModule?: WebAssembly.Module;
  outputBreakMs?: number;
  running: () => boolean;
  watchRunning: (listener: () => void) => () => void;
  onError: (listener: (message: string) => void) => void;
  close: () => void;
  input?: AudioThreadInput;
};

export type OpenAudioThread = () => Promise<PlayerAudioThread>;

export type WorkletAudioThreadOptions = {
  getContext: () => AudioContext;
  audioOutput: EngineAudioOutput;
  compileStretch: CompileStretch;
  outputBreakMs: number;
};

export const createWorkletAudioThread =
  (options: WorkletAudioThreadOptions): OpenAudioThread =>
  async () => {
    const context = options.getContext();
    const compiling = options.compileStretch();
    await context.audioWorklet.addModule(playerWorkletUrl);
    const stretchModule = await compiling;
    const node = new AudioWorkletNode(context, playerProcessorName, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    node.connect(options.audioOutput.getOutputNode());
    const running = () => context.state === 'running';
    const watchRunning = (listener: () => void) => {
      context.addEventListener('statechange', listener);
      return () => {
        context.removeEventListener('statechange', listener);
      };
    };
    const port = limitWorkletStart(node.port, { running, watchRunning });
    return {
      sampleRate: context.sampleRate,
      port,
      createChannel: () => new MessageChannel(),
      stretchModule,
      outputBreakMs: options.outputBreakMs,
      running,
      watchRunning,
      onError: (listener) => {
        node.onprocessorerror = (event) => {
          listener(event.message);
        };
      },
      close: () => {
        port.close();
        node.disconnect();
      },
      input: createWorkletInput(context, node),
    };
  };
