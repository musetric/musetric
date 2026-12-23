import { type Store } from '../common/store.js';
import { type EngineState, isTransportBusy } from '../state.js';

type TransportCommand = () => Promise<void>;

type CommandKind = 'command' | 'start' | 'lossStop';

type WaitingCommand = {
  kind: CommandKind;
  command: TransportCommand;
  settle: (done: Promise<void>) => void;
  lost?: () => void;
  losses: number;
};

export type EngineCommandQueue = {
  run: (command: TransportCommand) => Promise<void>;
  runStart: (command: TransportCommand, lost?: () => void) => Promise<void>;
  runStop: (command: TransportCommand) => Promise<void>;
  runLossStop: (command: TransportCommand) => Promise<void>;
  holdStarts: () => () => void;
};

export const createEngineCommandQueue = (
  store: Store<EngineState>,
): EngineCommandQueue => {
  let waiting: WaitingCommand[] = [];
  let losses = 0;
  let holds = 0;
  const free = (kind: CommandKind) =>
    !isTransportBusy(store.get()) && (kind !== 'start' || holds === 0);

  const drain = () => {
    while (waiting.length > 0 && free(waiting[0].kind)) {
      const [next, ...rest] = waiting;
      waiting = rest;
      next.settle(next.command());
    }
  };

  const drop = (isDropped: (waited: WaitingCommand) => boolean) => {
    const dropped = waiting.filter(isDropped);
    waiting = waiting.filter((waited) => !isDropped(waited));
    for (const { settle } of dropped) {
      settle(Promise.resolve());
    }
    return dropped;
  };

  store.subscribe(isTransportBusy, (busy) => {
    if (!busy) {
      queueMicrotask(drain);
    }
  });

  const enqueue = async (
    kind: CommandKind,
    command: TransportCommand,
    lost?: () => void,
  ): Promise<void> => {
    if (waiting.length === 0 && free(kind)) {
      return command();
    }
    return new Promise<void>((resolve) => {
      waiting.push({ kind, command, settle: resolve, lost, losses });
    });
  };

  return {
    run: async (command) => enqueue('command', command),
    runStart: async (command, lost) => enqueue('start', command, lost),
    runStop: async (command) => {
      drop((waited) => waited.kind !== 'lossStop');
      return enqueue('command', command);
    },
    runLossStop: async (command) => {
      if (holds === 0) {
        losses += 1;
      }
      const dropped = drop(
        (waited) => waited.kind !== 'lossStop' && waited.losses < losses,
      );
      for (const { lost } of dropped) {
        lost?.();
      }
      return new Promise<void>((resolve) => {
        waiting = [
          { kind: 'lossStop', command, settle: resolve, losses },
          ...waiting,
        ];
        drain();
      });
    },
    holdStarts: () => {
      losses += 1;
      holds += 1;
      return () => {
        holds -= 1;
        drain();
      };
    },
  };
};
