import { type EngineAudioOutput } from '../audioOutput/index.js';
import playerWorkletUrl from './player.worklet.ts?worker&url';
import {
  type PlayerPort,
  type PlayerPortChannel,
  playerProcessorName,
} from './protocol.cross.js';
import { type CompileStretch } from './stretchModule.js';

export type AudioThreadInput = {
  context: AudioContext;
  connect: (source: AudioNode) => () => void;
};

export type PlayerAudioThread = {
  sampleRate: number;
  port: PlayerPort;
  createChannel: () => PlayerPortChannel;
  stretchModule?: WebAssembly.Module;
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
    return {
      sampleRate: context.sampleRate,
      port: node.port,
      createChannel: () => new MessageChannel(),
      stretchModule,
      running: () => context.state === 'running',
      watchRunning: (listener) => {
        context.addEventListener('statechange', listener);
        return () => {
          context.removeEventListener('statechange', listener);
        };
      },
      onError: (listener) => {
        node.onprocessorerror = (event) => {
          listener(event.message);
        };
      },
      close: () => {
        node.port.close();
        node.disconnect();
      },
      input: {
        context,
        connect: (source) => {
          source.connect(node);
          return () => {
            source.disconnect(node);
          };
        },
      },
    };
  };
