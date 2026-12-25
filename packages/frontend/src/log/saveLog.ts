import { api } from '@musetric/api';
import { saveFile } from '../common/saveFile.js';
import { pageLog } from './pageLog.js';

export const saveLog = async (): Promise<void> => {
  await pageLog.flush();
  await saveFile(api.log.read.base.endpoint());
};
