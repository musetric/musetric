import {
  type ControlledPromise,
  createControlledPromise,
} from '@musetric/utils';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type HeardTakes } from '../takeLoudness/heardTakes.js';
import {
  type engineProjectChannel,
  type EngineProjectInboundMethods,
  type SettledLoopTry,
} from './protocol.cross.js';

export type LoopTries = {
  settleLoopTry: (keep: boolean) => Promise<SettledLoopTry | undefined>;
  selectLoopTry: (tryId: string | undefined) => void;
  deleteLoopTry: (tryId: string) => void;
  discardLoopTries: () => void;
  insertLoopTry: (projectId: number, tryId: string) => Promise<boolean>;
};

type OwnLoopTries = {
  methods: LoopTries;
  handlers: Pick<
    EngineProjectInboundMethods,
    'loopTryHeard' | 'loopTrySettled' | 'loopTryInserted'
  >;
};

export type CreateLoopTriesOptions = {
  port: ReturnType<typeof engineProjectChannel.outbound<Worker>>;
  store: Store<EngineStoreState>;
  heardTakes: HeardTakes;
  sampleRate: number;
};

export const createLoopTries = (
  options: CreateLoopTriesOptions,
): OwnLoopTries => {
  const { port, store, heardTakes, sampleRate } = options;
  let settlePromise: ControlledPromise<SettledLoopTry | undefined> | undefined =
    undefined;
  let insertPromise: ControlledPromise<boolean> | undefined = undefined;

  return {
    methods: {
      settleLoopTry: async (keep) => {
        settlePromise = createControlledPromise<SettledLoopTry | undefined>();
        const { promise } = settlePromise;
        port.methods.settleLoopTry({ keep });
        return await promise;
      },
      selectLoopTry: (tryId) => {
        port.methods.selectLoopTry({ tryId });
      },
      deleteLoopTry: (tryId) => {
        heardTakes.drop(tryId);
        port.methods.deleteLoopTry({ tryId });
      },
      discardLoopTries: () => {
        for (const tryId of store.get().droppedTryIds) {
          heardTakes.drop(tryId);
        }
        port.methods.discardLoopTries();
      },
      insertLoopTry: async (projectId, tryId) => {
        insertPromise = createControlledPromise<boolean>();
        const { promise } = insertPromise;
        port.methods.insertLoopTry({
          projectId,
          tryId,
          sampleRate,
          frameCount: store.get().frameCount ?? 0,
        });
        return await promise;
      },
    },
    handlers: {
      loopTryHeard: heardTakes.hearTry,
      loopTrySettled: (message) => {
        if (message.loopTry) {
          heardTakes.expect(message.loopTry.id);
        }
        settlePromise?.resolve(message.loopTry);
        settlePromise = undefined;
      },
      loopTryInserted: (message) => {
        insertPromise?.resolve(message.inserted);
        insertPromise = undefined;
      },
    },
  };
};
