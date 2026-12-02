import { type EngineAudioOutput } from '../audioOutput/index.js';
import playerWorkletUrl from './player.worklet.ts?worker&url';
import { playerProcessorName } from './protocol.cross.js';
import { type CompileStretch } from './stretchModule.js';

export type PlayerTransport = {
  sampleRate: number;
  port: MessagePort;
  stretchModule: WebAssembly.Module;
  context: AudioContext;
  running: () => boolean;
  watchRunning: (listener: () => void) => () => void;
  onError: (listener: (message: string) => void) => void;
  close: () => void;
  connectInput: (source: AudioNode) => () => void;
};

export type OpenPlayerTransport = () => Promise<PlayerTransport>;

export type WorkletTransportOptions = {
  getContext: () => AudioContext;
  audioOutput: EngineAudioOutput;
  compileStretch: CompileStretch;
};

export const createWorkletTransport =
  (options: WorkletTransportOptions): OpenPlayerTransport =>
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
      stretchModule,
      context,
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
      connectInput: (source) => {
        source.connect(node);
        return () => {
          source.disconnect(node);
        };
      },
    };
  };
