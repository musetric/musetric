import { describe, expect, it, vi } from 'vitest';
import { createViewWindowState } from '../viewWindow.worker.js';

const everything = { fromFrame: -Infinity, toFrame: Infinity };

const createPages = () => ({
  lead: { missingFrames: vi.fn(() => 0) },
  recording: { missingFrames: vi.fn(() => 0) },
});

describe('the start of a loop', () => {
  it('stays wanted as the picture will show it after the turn', () => {
    const viewWindow = createViewWindowState();
    viewWindow.remember({
      sampleRate: 1000,
      visibleTime: 5,
      playheadRatio: 0.4,
      litSpan: { fromFrame: 30_000, toFrame: 60_000 },
    });
    const { lead, recording } = createPages();

    viewWindow.keepLoopStart(lead, recording);

    const span = viewWindow.span(30_000);
    expect(span).toEqual({ from: 26_000, to: 35_000 });
    expect(lead.missingFrames.mock.calls).toEqual([[26_000, 35_000]]);
    expect(recording.missingFrames.mock.calls).toEqual([[span]]);
  });

  it('asks for nothing outside a loop', () => {
    const viewWindow = createViewWindowState();
    viewWindow.remember({
      sampleRate: 1000,
      visibleTime: 5,
      playheadRatio: 0.4,
      litSpan: { fromFrame: 30_000, toFrame: 60_000 },
    });
    viewWindow.remember({ litSpan: everything });
    const { lead, recording } = createPages();

    viewWindow.keepLoopStart(lead, recording);

    expect(lead.missingFrames).not.toHaveBeenCalled();
    expect(recording.missingFrames).not.toHaveBeenCalled();
  });
});
