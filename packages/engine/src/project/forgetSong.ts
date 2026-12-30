import { type EngineStoreState } from '../ownState.js';

export const forgetSong = (state: EngineStoreState): void => {
  state.statuses.project = 'pending';
  state.statuses.realtime = 'pending';
  state.takeRefusal = undefined;
  state.routeStop = undefined;
  state.takeLostSeconds = 0;
  state.sungTake = undefined;
  state.takeShift = undefined;
  state.frameCount = undefined;
  state.duration = 0;
  state.recordings = [];
  state.viewWindow = undefined;
  state.notesZoom = undefined;
  state.chosenSpectrumSpan = undefined;
  state.asideSpan = undefined;
  state.pitchGlide = undefined;
  state.voiceOpening = undefined;
  state.voiceBeyond = undefined;
  state.loopTries = [];
  state.droppedTryIds = [];
  state.placeWalk = undefined;
  state.loopSelectedTryId = undefined;
  state.loopTryPhase = undefined;
  state.loopTryLoudness = undefined;
  state.songAside = undefined;
};
