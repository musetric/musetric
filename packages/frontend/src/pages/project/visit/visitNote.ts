import { z } from 'zod';
import { createSessionValue } from '../../../common/sessionValue.js';
import { engine } from '../../../engine/engine.js';
import { useSettingsStore } from '../settings/store.js';
import { useProjectStore } from '../store.js';

const visitNoteSchema = z.object({
  projectId: z.number(),
  place: z.number(),
  duration: z.number(),
  range: z.object({ fromFrame: z.number(), toFrame: z.number() }).optional(),
  transposeSemitones: z.number(),
  tempoRatio: z.number(),
  voiceOctave: z.literal([-1, 0, 1]),
  spectrogramView: z.enum(['notes', 'spectrum']),
  expandedSpectrumLane: z.enum(['lead', 'recording', 'none']),
  notesZoom: z.number().optional(),
  chosenSpectrumSpan: z
    .object({ low: z.number(), high: z.number() })
    .optional(),
  detailsView: z.enum(['text', 'tracks']).optional(),
  spectrogramOpen: z.boolean(),
  chordsOpen: z.boolean(),
  visibleTime: z.number(),
  playheadRatio: z.number(),
});

export type VisitNote = z.infer<typeof visitNoteSchema>;

export const visitNote = createSessionValue('musetric.visit', visitNoteSchema);

export const noteVisit = (projectId: number): void => {
  const state = engine.store.get();
  const { visibleTime, playheadRatio } = useSettingsStore.getState();
  visitNote.write({
    ...state,
    ...useProjectStore.getState(),
    projectId,
    place: engine.position.read(),
    visibleTime,
    playheadRatio,
  });
};
