import { beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeTrackVolumePress } from '../trackVolume.js';
import { createVolumeStop } from '../volumeStop.js';

const track = 'lead';
const cellWidth = 150;
const onBlue = 50;
const onYellow = 120;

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

const press = (
  pointerType: string,
  places: Place[],
  last: string,
  startX = onBlue,
) => {
  const cell = Object.assign(new EventTarget(), {
    style: {},
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => false,
    getBoundingClientRect: () => ({ left: 0, width: cellWidth }),
  });
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const element = cell as unknown as HTMLElement;
  const dispose = subscribeTrackVolumePress(
    element,
    track,
    createVolumeStop({ onPush: vi.fn(), onHint: vi.fn() }),
  );
  const send = (type: string, place: Place) => {
    cell.dispatchEvent(
      Object.assign(new Event(type), {
        pointerId: 1,
        pointerType,
        isPrimary: true,
        button: 0,
        clientX: place[0],
        clientY: place[1],
      }),
    );
  };
  send('pointerdown', [startX, 10]);
  for (const place of places) {
    send('pointermove', place);
  }
  send(last, places.at(-1) ?? [startX, 10]);
  dispose();
};

describe.each(['touch', 'mouse'])('a press on a track volume by %s', (type) => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('Element', Blob);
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

    const speed = type === 'touch' ? 2 : 1;
    expect(player.setTrackVolume.mock.calls).toEqual([
      [track, 0.4],
      [track, (40 + 10 * speed) / 100],
      [track, (40 - 10 * speed) / 100],
    ]);
    expect(player.toggleTrackMute).not.toHaveBeenCalled();
  });

  it.each([
    ['ends at 100 % when it begins under it', onBlue, 1],
    ['goes to 150 % when it begins over 100 %', onYellow, 1.5],
  ])('%s', (_case, startX, most) => {
    press(
      type,
      [
        [startX + 10, 10],
        [startX + 200, 10],
      ],
      'pointerup',
      startX,
    );

    expect(player.setTrackVolume).toHaveBeenLastCalledWith(track, most);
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
