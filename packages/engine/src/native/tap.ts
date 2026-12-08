import { Channel } from '@tauri-apps/api/core';
import { decodeNativeChunk } from '../audioSession/nativeChunk.js';
import { type CapturedChunkListener } from '../audioSession/timedMicrophone.js';
import { call, readClockOffsetMs } from './bridge.js';

export const tapNativeInput = async (onTapped: CapturedChunkListener) => {
  const clockOffsetMs = await readClockOffsetMs();
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = (buffer) => {
    onTapped(decodeNativeChunk(buffer, clockOffsetMs).chunk);
  };
  await call('measure_tap', { onHeard: channel });
};
