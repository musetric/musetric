import { type EngineStoreState } from '../ownState.js';

export const getLeadVoiceDb = (
  state: Pick<EngineStoreState, 'leadLoudnessDb' | 'sourceGainDb'>,
): number | undefined =>
  state.leadLoudnessDb === undefined
    ? undefined
    : state.leadLoudnessDb - state.sourceGainDb;
