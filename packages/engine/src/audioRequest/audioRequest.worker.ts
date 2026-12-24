import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import { type StemType } from '@musetric/audio/es';
import axios from 'axios';
import { getRecordingRange } from './recordingRange.worker.js';

type ByteRange = {
  from: number;
  to: number | undefined;
  signal: AbortSignal;
};

const getRange = async (
  url: string,
  name: string,
  bytes: ByteRange,
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const { from, to, signal } = bytes;
  const response = await fetch(url, {
    signal,
    headers: {
      range:
        to === undefined
          ? `bytes=${String(from)}-`
          : `bytes=${String(from)}-${String(to - 1)}`,
    },
  });
  if (response.status === 404) {
    return undefined;
  }
  if (response.status !== 206) {
    throw new Error(`${name} answered ${response.status} to a range`);
  }
  return new Uint8Array(await response.arrayBuffer());
};

export const getStemBlobIds = async (
  projectId: number,
  signal: AbortSignal,
): Promise<Record<StemType, string>> =>
  await requestWithAxios(axios, api.audio.stems.base, {
    params: {
      projectId,
    },
    signal,
  });

export type MasterAudioRange = ByteRange & {
  projectId: number;
  type: StemType;
  blobId: string;
};

export const getMasterAudioRange = async (
  range: MasterAudioRange,
): Promise<Uint8Array> => {
  const { projectId, type, blobId } = range;
  const name = `The ${type} master of project ${projectId}`;
  const bytes = await getRange(
    api.audio.masterContent.base.endpoint({ projectId, type, blobId }),
    name,
    range,
  );
  if (!bytes) {
    throw new Error(`${name} is not found`);
  }
  return bytes;
};

export type RecordingPieceRange = Omit<ByteRange, 'to'> & {
  to: number;
  projectId: number;
  recordingId: number;
  blobId: string;
};

export const getRecordingPieceRange = async (
  range: RecordingPieceRange,
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const { projectId, recordingId, blobId } = range;
  return await getRecordingRange(
    api.audio.recordingPiece.base.endpoint({ projectId, recordingId, blobId }),
    range,
  );
};

export const getRecordingList = async (
  projectId: number,
  signal: AbortSignal,
) =>
  await requestWithAxios(axios, api.recording.list.base, {
    params: {
      projectId,
    },
    signal,
  });

export const getRecordingPieces = async (
  projectId: number,
  recordingId: number,
  signal: AbortSignal,
) =>
  await requestWithAxios(axios, api.audio.recordingPieces.base, {
    params: {
      projectId,
      recordingId,
    },
    signal,
  });

export const getMasterWave = async (
  projectId: number,
  type: StemType,
  signal: AbortSignal,
) =>
  await requestWithAxios(axios, api.audio.masterWave.base, {
    params: {
      projectId,
      type,
    },
    signal,
  });

export const getRecordingAudioWave = async (
  projectId: number,
  recordingId: number,
  signal: AbortSignal,
) =>
  await requestWithAxios(axios, api.audio.recordingWave.base, {
    params: {
      projectId,
      recordingId,
    },
    signal,
  });
