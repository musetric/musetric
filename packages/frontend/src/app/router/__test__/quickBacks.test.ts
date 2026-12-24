import {
  createPathRoute,
  guardLeaving,
  watchLocation,
} from '@musetric/spa-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const songDepth = 3;

const history = {
  state: { depth: songDepth },
  go: vi.fn<(step: number) => void>(),
};
const location = { pathname: '/song', search: '', hash: '' };
const page = Object.assign(new EventTarget(), { history, location });

const landAt = (depth: number) => {
  history.state = { depth };
  location.pathname = depth === songDepth ? '/song' : '/';
  page.dispatchEvent(new Event('popstate'));
};

describe('a Back that something in the song holds', () => {
  const act = vi.fn();
  const holds = vi.fn<(leave: () => void) => (() => void) | undefined>();
  let forget: (() => void)[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('window', page);
    history.state = { depth: songDepth };
    location.pathname = '/song';
    holds.mockReturnValue(act);
    forget = [guardLeaving(holds), watchLocation()];
  });

  afterEach(() => {
    for (const end of forget) {
      end();
    }
    vi.unstubAllGlobals();
  });

  it('acts once the address of the song is back', () => {
    landAt(2);
    expect(history.go).toHaveBeenLastCalledWith(1);
    expect(act).not.toHaveBeenCalled();
    landAt(songDepth);
    expect(act).toHaveBeenCalledTimes(1);
    expect(history.go).toHaveBeenCalledTimes(1);
  });

  it('shows the song also while the address is away', () => {
    const song = createPathRoute({ pattern: '/song' });
    landAt(2);
    expect(location.pathname).toBe('/');
    expect(song.match()).toEqual({});
    landAt(songDepth);
    holds.mockReturnValue(undefined);
    landAt(2);
    expect(song.match()).toBeUndefined();
  });

  it('goes on where it was pressed to when it is let go', () => {
    landAt(2);
    landAt(songDepth);
    holds.mock.lastCall?.[0]();
    expect(history.go).toHaveBeenLastCalledWith(-1);
    holds.mockReturnValue(undefined);
    landAt(2);
    expect(act).toHaveBeenCalledTimes(1);
    expect(history.go).toHaveBeenCalledTimes(2);
  });

  it('brings the address back though a second Back swallowed the way back', () => {
    const again = vi.fn();
    landAt(2);
    landAt(1);
    expect(history.go).toHaveBeenLastCalledWith(2);
    expect(act).not.toHaveBeenCalled();
    holds.mockReturnValue(again);
    landAt(songDepth);
    expect(act).toHaveBeenCalledTimes(1);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing by a second Back that nothing holds any more', () => {
    landAt(2);
    landAt(1);
    holds.mockReturnValue(undefined);
    landAt(songDepth);
    expect(act).toHaveBeenCalledTimes(1);
    expect(history.go).toHaveBeenCalledTimes(2);
  });

  it('turns round when it lands beyond the song', () => {
    landAt(2);
    landAt(1);
    landAt(4);
    expect(history.go).toHaveBeenLastCalledWith(-1);
    landAt(songDepth);
    expect(act).toHaveBeenCalledTimes(2);
  });
});
