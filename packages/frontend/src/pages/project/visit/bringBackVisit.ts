import { engine } from '../../../engine/engine.js';
import { useSettingsStore } from '../settings/store.js';
import { useProjectStore } from '../store.js';
import { type VisitNote } from './visitNote.js';

export const bringBackVisit = (note: VisitNote): void => {
  const { player, view } = engine;
  const { detailsView, spectrogramOpen, chordsOpen } = note;
  const { visibleTime, playheadRatio } = note;
  useProjectStore.setState({ detailsView, spectrogramOpen, chordsOpen });
  useSettingsStore.setState({ visibleTime, playheadRatio });
  view.setSpectrogramView(note.spectrogramView);
  view.setExpandedSpectrumLane(note.expandedSpectrumLane);
  view.openZoomed(note);
  player.setTransposeSemitones(note.transposeSemitones);
  player.setTempoRatio(note.tempoRatio);
  player.setVoiceOctave(note.voiceOctave);
  player.openAt(note.place, note.duration);
  player.setRange(note.range);
};

export const dropBeyondEnd = (frameCount: number): void => {
  const { player, position, store } = engine;
  const { range } = store.get();
  if (range && range.toFrame > frameCount) {
    player.closeLoop();
  }
  if (position.read() > frameCount) {
    player.seek(0, 'player');
  }
};

export const forgetBroughtBack = (): void => {
  const { player, view } = engine;
  void player.leaveSong();
  view.openZoomed({});
};
