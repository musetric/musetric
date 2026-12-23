import { beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeTrackVolumePress } from '../trackVolume.js';

const track = 'lead';
const cellWidth = 100;

const player = vi.hoisted(() => ({
  setTrackVolume: vi.fn(),
  rememberTrackVolume: vi.fn(),
  toggleTrackMute: vi.fn(),
}));
vi.mock('../../../../engine/engine.js', () => ({
  engine: { player, store: { get: () => ({ trackVolumes: { lead: 0.4 } }) } },
}));
vi.mock('../../haptics.js', () => ({
  playHaptic: vi.fn(),
  playCrossedTick: vi.fn(),
}));

type Place = readonly [x: number, y: number];

const press = (pointerType: string, places: Place[], last: string) => {
  const captured = new Set<number>();
  const cell = Object.assign(new EventTarget(), {
    style: {},
    setPointerCapture: (id: number) => captured.add(id),
    releasePointerCapture: (id: number) => captured.delete(id),
    hasPointerCapture: (id: number) => captured.has(id),
    getBoundingClientRect: () => ({ width: cellWidth }),
  });
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const element = cell as unknown as HTMLElement;
  const dispose = subscribeTrackVolumePress(element, track);
  const send = (type: string, [clientX, clientY]: Place) => {
    const pointer = { pointerId: 1, pointerType, isPrimary: true, button: 0 };
    cell.dispatchEvent(
      Object.assign(new Event(type), { ...pointer, clientX, clientY }),
    );
  };
  send('pointerdown', [50, 10]);
  for (const place of places) {
    send('pointermove', place);
  }
  send(last, places.at(-1) ?? [50, 10]);
  dispose();
};

describe.each(['touch', 'mouse'])('a press on a track volume by %s', (type) => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('Element', class extends EventTarget {});
  });

  it('toggles the volume once when it stays in its place', () => {
    press(type, [[53, 12]], 'pointerup');

    expect(player.toggleTrackMute.mock.calls).toEqual([[track]]);
    expect(player.setTrackVolume).not.toHaveBeenCalled();
  });

  it('only sets the volume when it moves along the cell, back to its start too', () => {
    press(
      type,
      [
        [60, 10],
        [70, 10],
        [50, 10],
      ],
      'pointerup',
    );

    expect(player.setTrackVolume.mock.calls).toEqual([
      [track, 0.4],
      [track, 0.6],
      [track, 0.2],
    ]);
    expect(player.toggleTrackMute).not.toHaveBeenCalled();
  });

  it.each([
    ['slides off across the cell', [[52, 40]], 'pointerup'],
    ['is taken away by the system', [], 'pointercancel'],
  ] satisfies [string, Place[], string][])(
    'changes nothing when it %s',
    (_case, places, last) => {
      press(type, places, last);

      expect(player.toggleTrackMute).not.toHaveBeenCalled();
      expect(player.setTrackVolume).not.toHaveBeenCalled();
    },
  );
});
