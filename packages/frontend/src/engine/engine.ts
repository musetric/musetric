import { createEngine } from '@musetric/engine';
import { keptSound } from './keptSound.js';

export const engine = createEngine(keptSound.read());
