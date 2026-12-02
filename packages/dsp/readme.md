# @musetric/dsp

Musetric's audio code in Rust: decoding, resampling, the FLAC, WAV, M4A and MP3 writers, loudness, wave peaks, stretch, the renderer of a song, the core of the player, the microphone's ring and the calibration of the latency. The host links the crate `musetric-dsp` natively, and the same crate builds to WebAssembly as this npm package, so a page computes what the host computes.

| Module                  | Features                      | What it holds                                                                                                                                                                                                                                  |
| ----------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@musetric/dsp/decode`  | `web-decode`                  | `Decoder`, `FlacFeed` and `FlacPages` for FLAC and WAV, `Resampler` and `WavePeaks`                                                                                                                                                            |
| `@musetric/dsp/songs`   | `opus`, `songs`, `web-decode` | the bindings of `decode` for every format the host decodes, Opus included                                                                                                                                                                      |
| `@musetric/dsp/stretch` | `web-stretch`                 | the core of the player's worklet: `openPlayer` and the functions that take its handle                                                                                                                                                          |
| `@musetric/dsp/capture` | `web-capture`                 | the ring of the microphone's worklets, read at any position through a sinc kernel: `openCapture` and the functions that take its handle; the calibration's clicks and their detector: `openCalibration` and the functions that take its handle |

## API

```sh
npm install @musetric/dsp
```

```ts
import init, { Decoder } from '@musetric/dsp/songs';

await init();
const decoder = new Decoder(bytes, 'mp3', 48_000, false);
for (let chunk = decoder.read(); chunk; chunk = decoder.read()) {
  consume(chunk);
}
decoder.free();
```

Each module is an ES module for the web. Its default export `init` fetches its WebAssembly from beside it, through `new URL(..., import.meta.url)`, which bundlers such as Vite follow, and returns the module's exports, `memory` among them; `initSync({ module })` takes a compiled `WebAssembly.Module` or its bytes instead. Samples are 32-bit floats, interleaved by frame, and a failure throws an `Error` with the message of Rust. A class holds memory of the module until `free()`, or the end of its `using` block. A pointer is a byte offset into `memory` and stays valid until the next call into the module, which may grow the memory and replace `memory.buffer`.

### `songs` and `decode`

- `new Decoder(bytes, extension, sampleRate, keepChannels)` opens a whole file. `extension`, such as `'mp3'`, is a hint to the probe of the format, and `null` leaves the probe to the content. `sampleRate` is the rate of the output, through the resampler below, and `null` keeps the file's own. `keepChannels` keeps the channels of the file; `false` folds them to stereo, a mono file to both sides at -3 dB. `channels` and `sampleRate` are those of the output, and `frameCount` is the count of frames that the container declares, at the output rate, or `undefined` when it declares none, as a fragmented MP4 does; the frames decoded may differ from it at the edges, by the priming of AAC or the pre-skip of Opus. `read()` returns the next samples, an empty array while the resampler fills, and `undefined` after the end of the file.
- `new FlacFeed(sampleRate)` decodes FLAC that arrives in parts, with the channels of the stream, at `sampleRate` or the stream's own rate. `push(bytes)` takes the next bytes and returns how many samples it has decoded, which wait at `readyPointer`; a part is decoded once the seek table says that all of it has arrived, so a stream without a seek table is decoded by `finish()`, which decodes what is left and returns the same. `channels` and `frameCount`, at the output rate, are known once the header has arrived, and `frameCount` only when the header counts the frames.
- `FlacPages.read(prefix)` reads the header of a FLAC master from its first bytes, or returns `undefined` while they do not hold all of it, and cuts the master into pages at the points of its seek table, so that a page is fetched by a range request and decoded alone. `channels`, `sampleRate`, `frameCount` and `pageCount` describe the master; `pageStart(index)` and `pageFrames(index)` give the frames of a page, and `byteStart(index)` and `byteEnd(index)` its bytes, with `byteEnd` `undefined` for the last page, which runs to the end of the file. `decode(index, bytes)` decodes the bytes of a page at the master's own rate, one channel after another. `decodeMean(index, bytes)` decodes a stereo page to the mean of its two channels, the downmix the host analyses the voice with.
- `new Resampler(input, output, channels)` converts between two rates with the FFT resampler of rubato, and passes the samples through when they are equal. `convert(samples)` returns the output ready so far, without the resampler's delay. `flush(inputFrames)`, given the count of every input frame, returns the rest, so that the whole output holds `round(inputFrames * output / input)` frames.
- `new WavePeaks(frameCount)` traces the waveform of a song of `frameCount` frames, as the host traces it: 3840 pairs of the minimum and the maximum of the mean of the two channels, each over an equal span of the frames. `push(samples)` takes the next stereo samples, and the frames past `frameCount` are left out; `peaks()` returns the 7680 floats traced so far, with zeros for the spans that no sample has reached.

### `stretch`

The core of the player, `player::Player`, on a handle that lives as long as the module: commands and frames in, samples and events out, with no I/O and no clock of its own. It holds the transport, which applies the commands in order behind the fade of a cut, maps the output's frames to the song's frames heard, publishes the playhead and asks for the pages around the position, and the renderer of a song, with the pages of the stems' masters, the pieces of a recording and the streaming stretch and pitch shift of Signalsmith Stretch, ported to Rust, rendered one quantum at a time, faded by the cut and clicked by the metronome. The host runs the same renderer natively in `render::render_song`, quantum by quantum from the first frame, so an export holds the samples the player plays. It places a take in the song too: the lead-in of the sound still in the output, a try's punch-in and the end of its pass, the skip of the input's latency and the drain at the end, and the mean of two channels clamped to a sample, cut into chunks of 256 frames.

- `openPlayer(sampleRate)` returns a handle.
- `setPlayerTrack(handle, track, frameCount, pageStarts)` lays a track out in pages, the frames where each begins, and keeps its pages while the layout stays; the tracks 0, 1 and 2 are the lead, the backing and the instrumental, and the takes follow them. `playerPageInput(handle, track, index, sampleCount)` returns the pointer where the samples of a page go, one channel after another, or 0 when the page does not fit its layout; `dropPlayerPage(handle, track, index)` frees its slot, and `reservePlayerPages(handle, count)` makes the slots ahead. A page that is not there renders as silence, and the player waits for the pages around its position before it plays on.
- `setPlayerVolumes(handle, volumes)` sets the gain of each stem, `setPlayerTempo(handle, tempo)` and `setPlayerTranspose(handle, semitones)` the song's tempo and key, `setPlayerVoice(handle, octave, shifted)` the octave the voice moves by, which renders the lead apart with its formants kept and moves the takes, and `setPlayerRecordingVolume(handle, volume)` the gain of the takes; `refillPlayer(handle)` primes the stretch again at the next frame, and `resetPlayer(handle)` empties it.
- `setPlayerTakes(handle, pieces)` lays out the pieces of the recording that sound, six numbers each, `[track, songStart, tempo, transpose, octave, frameCount]`: a piece is sung from the song frame `songStart` on its track, a later one over an earlier one. It returns `false` when the numbers do not fit or a piece lies on the track of a stem.
- `setMetronomeBeats(handle, beats, downbeats)` sets the beats of the metronome, as song frames, with a nonzero `downbeats` entry for each accented one, and `setMetronome(handle, enabled, volume)` turns its clicks on or off, sets their gain and finds the first beat at the frame heard.
- `applyPlayer(handle, at, command)` applies a command at the output's frame `at`, the numbers of `command` after its kind: `1` Play `[command, revision, latency, inputLatency]`, `2` Stop `[command, revision, frame]`, `3` frozen `[command, frozen]`, `4` a seek `[command, revision, frame]`, `5` the latencies `[latency, inputLatency]`, `6` the output's offset `[seconds]`, `7` the range `[command, set, from, to, once, stopped, stop]`, `8` a take starts `[take, revision, latency, inputLatency, frame, pass]`, `9` a song mounted `[frameCount]`, `10` unmounted and `11` the take flushes once the input's latency has drained, in order with the transport. It returns `false` for a command it does not know, a number that is not finite, an input latency that is not whole or a range whose end is not past its start.
- `playerInput(handle, frames)` returns the pointer where the input of a quantum goes, `frames` samples of each of the `playerInputChannels()` channels a take reads. `beginPlayerQuantum(handle, at, frames, channels)` starts a quantum at the output's frame `at` with an input of `channels` channels, 0 for none, places the input in the take and returns whether the quantum plays, or `undefined` when it refuses the input: more channels than a take reads, or `frames` other than the input's. `endPlayerQuantum(handle)` renders a quantum that plays into the buffer at `playerOutput(handle)`, the `playerChannels()` channels one after another, and returns `false` when no quantum waits for it. The events of the take are taken between the two calls, so that a fault while rendering does not lose them.
- `takePlayerEvents(handle)` moves the events of the last calls into the buffer at `playerEvents(handle)` and returns its count of numbers, each event its kind and then its numbers: `1` an ack `[command, playing, motion, frame, revision, ended, glide]`, the motion `0` stopped, `1` rolling, `2` held and `3` buffering; `2` the song mounted; `3` a line of the playhead `[heard, frame, revision, outputFrame, startOutputFrame, rate, endFrame, offset set, offset, loop set, from, to]`; `4` a request for the pages `[frame, loop set, from, to]`; `5` a take starts `[take]`, the number its command carried; `6` a chunk of it, at most `playerChunkFrames()` samples, `[sequence, startFrame, offset, length, ...samples]`; `7` it ends `[sequence, active]`, whether a take had started; `8` a try's pass starts and `9` it ends `[complete]`.

### `capture`

A ring of the last 131 072 samples of one channel, read at any position between them through a windowed sinc kernel, on a handle that lives as long as the module.

- `openCapture()` returns a handle.
- `captureInput(handle, length)` returns the pointer where `length` samples go before `writeCapture(handle, frame, length)` stores them from the frame `frame` of the recording; the frames it skips are silence.
- `setCaptureStep(handle, step)` sets the step of the reads to come: above 1, the kernel's cutoff falls to `1 / step`, against aliasing.
- `renderCapture(handle, at, ratio, length)` reads `length` samples from the position `at`, `ratio` frames apart, into the buffer at `captureOutput(handle)`, and returns the position after the last.
- `clearCapture(handle)` empties the ring.

The calibration of the latency, `calibration::Session`, on its own handle: it plays five clicks of 80 ms at 1800 Hz, a second apart and 0.25 s ahead, into its output, finds each in the input through a band-pass at their frequency, and judges them as the page showed them: a click stands clear 10 times above its noise, faint 7 times, stray off the others by more than 10 ms, or missed; three clear clicks that agree give the median latency.

- `openCalibration(sampleRate)` returns a handle and reserves what a calibration at that rate holds, so that starting one allocates nothing; `closeCalibration(handle)` frees it, and the next open takes its place.
- `startCalibration(handle, now, searchOffset)` plans the clicks from the time `now`, in seconds, and looks for each `searchOffset` frames after it plays.
- `calibrationInput(handle, frames)` and `calibrationOutput(handle, frames)` return the pointers of a quantum's input and output; `processCalibration(handle, frame, hasInput)` plays the clicks into the output from the frame `frame` and reads the input when it has one.
- `takeCalibrationEvents(handle)` moves the events of the last calls into the buffer at `calibrationEvents(handle)` and returns its count of numbers: `1` a level every 10 ms `[click, level, quiet]`, the click `-1` before the first; `2` a click heard and `3` its window closed `[click, ...peak, verdict]`, a peak `[clickFrame, onsetFrame, peakValue, noiseValue]`; `4` the end `[count, ...verdicts, outcome]`, a measured outcome followed by `[latency, count, ...latencies]`; `5` a failure, an input that is not finite.
- `calibrationNames()` gives the names of the verdicts and of the outcomes in the order of their numbers, `clear,faint,stray,missed;measured,quiet,unsteady,noisy,silent`, as ASCII bytes, `calibrationClickCount()` the count of the clicks and `calibrationSeconds()` the seconds from the start to the end of a calibration.

`@musetric/dsp/stretch.wasm` and `@musetric/dsp/capture.wasm` are their WebAssembly files, which a page compiles for an AudioWorklet, since a worklet can fetch nothing; the worklet passes the module to `initSync`.

The package carries `license.md`, the project's `thirdPartyNotices.md`, with the notices of `symphonia-opus` and of the ports of Signalsmith Stretch and Signalsmith Linear that it builds in, and `notices/crates.md`, with the licenses of the Rust crates compiled into its WebAssembly modules.

## Development

```sh
pnpm build:project
```

`build:project` builds the crate for `wasm32-unknown-unknown` once per module, each with only the features its pages call, and writes every module to `dist/` with wasm-bindgen for the web target; `build:app` builds only the modules the app imports, and every build of the app runs it first ([the app's commands](../app/readme.md#commands)). It needs `wasm-bindgen-cli` at the version of `wasm-bindgen` in `packages/server/Cargo.lock`:

```sh
cargo install wasm-bindgen-cli --version <version> --locked
```

- The crate is a member of the Cargo workspace of `packages/server`: its toolchain, lockfile, lints and clippy settings are the host's, and `pnpm check:rust` of `packages/server` checks it natively and as WebAssembly with every feature.
- The default features turn everything on: every format Symphonia reads (`songs`) and Opus (`opus`), which the host decodes, and every binding, which the checks cover. The writers and loudness have no bindings, since the host writes every file.
- Every test runs on both targets; `tests/bytes.rs` holds the digests that every build must write: the renderer in five scenes at 48 and 44.1 kHz, the metronome's clicks across a loop's turn, the capture's reads and rustfft's transforms at every size the stretch plans. Its binary built for `aarch64-linux-android`, or its page from `wasm-bindgen-test-runner` in a WebView, checks a device.
- Every transcendental comes from `libm`, which computes the same bits in every build: the `disallowed-methods` of `packages/server/clippy.toml` refuse those of `std` and `num_complex`. Only rustfft takes its twiddles from `std`, in f64 rounded to f32, which `tests/bytes.rs` checks.
- `pnpm compare:samples --channels <count> --cap <difference> <reference.f32> <candidate.f32>` compares two renders of 32-bit floats, little-endian and interleaved, for a change that is not exact to the bit: it refuses the candidate when one sample differs by more than the cap, set per output before the run, and first refuses its negative controls: NaN, infinity, a wrong shape, a shortened output, a permutation and one changed sample.
- The stretch and capture modules import nothing from JavaScript, so that they load in an AudioWorklet, which has no `TextDecoder`: their bindings are functions of a handle, not a class, whose borrow checks would throw messages.
- Opus is decoded by `symphonia-opus`, in Rust, which `packages/server/Cargo.toml` takes through `[patch.crates-io]` from its fork [musetric/symphonia-opus](https://github.com/musetric/symphonia-opus) at one commit: the decoder computes its cosines, sines, exponentials and powers through `libm`, so that the host and WebAssembly decode the same samples. `decode.rs` trims the pre-skip and the end padding of an Opus stream, which `symphonia-opus` leaves to the reader, so that a song decodes to as many frames as `frame_count` gives.
