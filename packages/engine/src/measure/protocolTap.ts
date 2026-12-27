import { type PlayheadValue } from '@musetric/transport';
import { type MessagePortLike } from '@musetric/utils/cross/messagePort';
import { readEpochMs } from '../common/epochTime.cross.js';
import {
  type EngineTapChannel,
  type EngineTapListener,
} from '../protocol.cross.js';

const browserOnlyTypes = new Set(['boot', 'setOutputClock', 'booted']);

type PortMessage = { type: string; payload: unknown };

const isPortMessage = (value: unknown): value is PortMessage =>
  value instanceof Object &&
  'type' in value &&
  typeof value.type === 'string' &&
  'payload' in value;

export type ProtocolTap = {
  tapPort: (port: MessagePortLike) => MessagePortLike;
  recordPlayhead: (value: PlayheadValue) => void;
  listen: (listener: EngineTapListener) => () => void;
};

export const createProtocolTap = (): ProtocolTap => {
  const listeners = new Set<EngineTapListener>();
  const record = (
    channel: EngineTapChannel,
    type: string,
    message: unknown,
  ) => {
    for (const listener of listeners) {
      listener({ atMs: readEpochMs(), channel, type, message });
    }
  };
  const recordPort = (channel: EngineTapChannel, data: unknown) => {
    if (
      listeners.size > 0 &&
      isPortMessage(data) &&
      !browserOnlyTypes.has(data.type)
    ) {
      record(channel, data.type, data.payload);
    }
  };

  return {
    tapPort: (port) => {
      const tapped: MessagePortLike = {
        postMessage: (message, transfer = []) => {
          recordPort('command', message);
          port.postMessage(message, transfer);
        },
        // eslint-disable-next-line musetric/no-null-literal -- a port starts with no handler, as the DOM's MessagePort does
        onmessage: null,
      };
      port.onmessage = (event) => {
        recordPort('event', event.data);
        return tapped.onmessage?.(event);
      };
      return tapped;
    },
    recordPlayhead: (value) => {
      if (listeners.size > 0) {
        record('playhead', 'publish', value);
      }
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
