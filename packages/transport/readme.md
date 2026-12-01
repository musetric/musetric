# @musetric/transport

The pure part of the player's position and transport that runs on the page,
on the main thread and in the spectrogram worker of
[`@musetric/engine`](../engine/readme.md). Its TypeScript `lib` holds neither
the DOM nor the AudioWorklet, so it knows no port, node, timer or clock of its
own: the engine passes in every value and the time.

- **The playhead** (`playhead.ts`): the value the audio thread publishes, a
  line of the song frames heard against the output's frames, with the names
  of the motion (`motion.ts`) and of the range's repeat (`range.ts`) that the
  audio thread reports and takes. The timeline map that writes it, the only writer of the position
  ([#1369](https://github.com/musetric/musetric/issues/1369)), and the motion
  of what really sounds ([#1371](https://github.com/musetric/musetric/issues/1371))
  live in the player's core of [`@musetric/dsp`](../dsp/readme.md).
- **The presenter** (`playheadPresenter.ts`) turns that value and the time
  into the frame a view shows, the same on the main thread and in the
  spectrogram worker.
- **The session machine** (`session.ts`) holds what the user asked for, and
  writes the four readings of the transport into the engine's state with each
  transition ([#1371](https://github.com/musetric/musetric/issues/1371)).
