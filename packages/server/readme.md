# @musetric/server

The Rust host: HTTP API, storage, processing queue and GPU executor, a
self-contained Cargo workspace with its own toolchain pin and lockfile.

## Rules

- A change to the unit plan of transcription (stride, overlap, windows per
  unit, channels in or out) bumps its `DSP_VERSION`. Separation plans its units
  in `@musetric/ai` (`src/separation`): the host serves it the decoded mixture,
  stores the stems and the state each unit sends, and keeps none of its math.
- The host reads the
  [pins](https://github.com/musetric/headquarters/blob/main/practices/models.md#pins) of the models
  from the `pin.json` files of `packages/ai/src/runtime`, embedded at build
  time; `src/analysis/models.rs` adds only what the host keeps for itself: the
  folder and the label of each model in its cache.
- A model file counts as cached when its manifest `<file>.verified` matches
  it, or when its sha256 matches the pin, which writes the manifest anew
  (`crates/gpu/src/cache.rs`); the host downloads any other file again.
- An unpublished revision is tried in a local build only: the pin points at it
  with every changed file's sha256 and size, and the files go to the paths of
  `ModelBundle::cached` under the app's
  [`models` folder](../app/readme.md#data) before the step starts.
- The log of the last days is the host's (`src/kept_log.rs`): the lines of the
  process and what the page sends to `POST /api/log`. What it holds, and what it
  never names, is in the [readme of the app](../app/readme.md#log).
- A recording is `RecordingPiece` rows in the order of their ids, where a later
  piece sounds over an earlier one. The newest take lies on top as its own
  pieces, and the next take joins it with what lies below (`lay_pieces` of
  `src/recording/plan.rs`, `src/recording/store.rs`).
- What holds for a whole take is in its `RecordingTake` row. `change_take` of
  `src/realtime/change.rs` sets its octave and gain after the recording, there
  or in the `take.json` of a take not saved yet, and writes no sound. Where a
  take was sung over another, its first and last 256 frames hold the neighbor
  as loud as it was that day, so `correctionDb` keeps how much of `gainDb` came
  later.
- The octave of a take can change while it is sung. `RunningTake` of
  `src/realtime/running.rs` holds it from the moment the take is asked for,
  also while the take waits in line, and `take.json` has it before the page is
  answered.
- A run of a take sung on a phone's own speaker into its own microphone is
  also kept whole, as a `RecordingRun` row beside the pieces: the run as it
  was sung and, in a stereo file of the same frames, the song the speaker
  played while it was sung (`write_played` in `src/realtime/session.rs`). The
  rows follow the layers of the pieces, and `src/recording/beside.rs` forgets a
  run once no piece sung on the speaker sounds where later runs leave it
  showing.
- When such a take is saved, `src/recording/clean.rs` takes the song out of
  each of its runs with `musetric_dsp::cancel::take_out_song` on every core
  but one, before the runs are cut and joined into pieces: the pieces hold the
  run cleaned, and only its `RecordingRun` keeps it as it was sung.
- The host (`write_chunk` in `src/realtime/session.rs`) and the engine
  (`findRun` in `packages/engine/src/project/takePages.worker.ts`) split a
  take into runs by the same rule: a change to one is a change to both. Both
  fade a run out over the 256 frames before the place where a later run of the
  take lands on it, as a seek back does, so the later run, which rises from
  silence, does not cut the earlier voice at full level: the host in the run's
  stored audio, the engine as it reads the take it holds.
- A take comes from the socket of a page or, in an app, from a thread of its own
  process through `EmbeddedServer::start_take` (`src/realtime/hosted.rs`). Both
  are opened, stored and saved by the same functions of `src/realtime.rs`. The
  thread never waits: its samples are held in memory until the disk takes them.
- The takes of the process stand in a line: one begun while the last is being
  saved is recorded after it, and is not refused.
- Every socket is told the names of the song's stems, `project.opened`. A page that
  comes back knows by them that the host still has its song. It asks nothing on
  another connection for that, which may be one that died unnoticed.
- A page that comes back asks for its take with `recording.resume`. The host takes
  it from the page's old socket, also from one it has not found dead yet, and only a
  take that nobody writes is answered with `recording.finished`.
- A page that is left says `recording.finish` itself, and one whose socket closes
  with 1001 (going away) and a take still open counts as left too: its take is
  stored at once and remembered as cut. After any other end of the socket the take
  waits for its page, and for 10 s a new one is refused with `held`.
- Every page of the project, one that joins later too, gets `recording.started` of a
  take of the process and then its sound as it is sung, in packets of `live` in `src/realtime/packet.rs`. What was
  sung before the take was accepted comes joined into a few large ones, so a page
  that reads misses nothing. One that does not read loses the packets past
  `LIVE_PACKETS`, and its socket after the silence of the heartbeat. A try of a loop,
  which the process holds itself, is shown in the same packets through
  `EmbeddedServer::show_take` and never stored.
- A take that could not be saved stays on the disk and is tried again when a page
  opens its project, before the next take or edit, and when a page says
  `recording.saveLeft`: its “Try again”.
- A chunk whose offset is past the end of its run leaves a gap that the host
  fills with a fade to silence and back (`Run::bridge`), so a gap neither clicks
  nor lets an older take through.
- `requestWithAxios` gives every changing request a random name in
  `Idempotency-Key`. The host carries out each name once and answers a repeated
  one with the first answer (`src/once.rs`), because Chromium sends a request
  again by itself when its connection ends without an answer.
- It is the host of [the product](https://github.com/musetric/headquarters/blob/main/product.md#how-it-is-built): the units
  and checkpoints of a step are in `src/analysis/stage_attempt.rs`.
- Outside an app the host starts a browser of its own for the executor's page
  (`src/executor_browser.rs`). It ends that browser when no page has been
  connected for 30 s, as when the page's process died, and starts another. Each
  end doubles the time until a page comes, so that a slow start is not ended
  again and again.
- `crates/media` reads and writes the audio files of the host through
  `musetric-dsp` of `packages/dsp`, which decodes and encodes all audio, and
  the import of `src/routes/project.rs` refuses a format it cannot read with a
  message that says so.
- The separation stores the three stems at one scale, the one that keeps the
  loudest of them within a peak of 0.9 in its 16-bit master, so that they add
  up to the song at that scale and keep its balance. The source's row of
  `StemLoudness` is the song's loudness at that scale, so the source gain of
  `src/analysis/gains.rs` plays the stems at the target, as the tests
  `plays_stems_stored_under_the_song_at_14_lufs` and
  `keeps_stems_stored_under_the_song_at_a_true_peak_of_minus_1_dbtp` check.
- A silent stem goes to the absolute gate of BS.1770 instead of failing, as
  the test `puts_silence_on_the_absolute_gate_instead_of_failing` of
  `packages/dsp/src/loudness.rs` checks.
- The database has one migration, `V009_INITIAL` of `crates/db/src/schema.rs`,
  edited in place until the app has users: nobody has data to keep yet, and a
  migration written now would be carried forever. A database of an earlier
  version is copied to `backups/` beside it and a new one is begun: nothing is
  read from the copy, and the files it names are collected as unreferenced.
  This is revisited before the first release
  ([#1099](https://github.com/musetric/musetric/issues/1099)).
- The export is stretched by `stretch` of `packages/dsp`, the host's own Rust
  port of Signalsmith Stretch, which keeps it free of unsafe code and of a C++
  toolchain on every target.
- What is large and never changes has an address that names its file: the
  pictures, the stems and the pieces of takes. A browser may keep a picture and
  a stem unasked, a take never. What is small and may change is asked for each
  time, also by the page (`packages/api/src/common/requestWithAxios.dom.ts`):
  the number of a project says nothing of its content, for a new database counts
  from 1 again. A file that is read in ranges always has such an address, because
  the host answers `If-Range` for a stem without looking at the mark.
- A column that names a blob ends in `blobId`: the collector keeps exactly the
  files those columns name. `crates/db/src/tests.rs` checks that every such
  column is read by `REFERENCED_BLOB_IDS` of `crates/db/src/blob.rs`, and that
  every other `TEXT` column whose name ends in `Id` is known to hold no blob.

## Storage

The host keeps a project's files in two folders.

- `--blobs` holds the finished files, each under the first two byte pairs of
  its id (`blob_path` of `crates/db/src/blob.rs`). A file enters it only
  through `publish` of `src/publish.rs`, which moves it in and writes the row
  that names it while the collector waits. Every five minutes the collector of
  `src/garbage.rs` removes the files older than five minutes that no row
  names.
- `--work` holds what is not finished (`src/blobs.rs`): `upload/` the files of
  a request being read, `<project id>/<step>/` the area and checkpoints of a
  step, `<project id>/recording/` a folder for each take that is not saved yet,
  `cutTakes.json` the ids of the last 64 takes the host closed without their page
  (`src/realtime/cut.rs`), so a page that comes back for one hears that it was cut,
  also after a restart, `mixdown/` the exports of the last hour, and
  `executor-browser/` the profile of the executor's browser. A step removes
  its area when it finishes and keeps it after a failure or a pause, to resume
  from it.

A take's folder (`src/recording/area.rs`) holds its runs and `take.json`, which
names them, and goes away once the recording has the take. A take that could
not be saved, or whose host was killed, stays in it. The host saves it again at
its start, when the project is opened, before and after the next take, and before
an export or an edit of the project (`save_left_takes` of
`src/recording/manifest.rs`). The takes of a recording are saved in the order
they were sung: while one of them waits, the later ones wait in folders of their
own. Until then the recording list names the cause in `unsaved`.
Removing a recording removes its folders. One whose `take.json` is damaged can
never be saved: it holds up no other take and stays until then, with the cause
`damaged`. A new folder is named later than every one that is there, also when
the clock of the computer went back. A take whose files lie straight in
`recording/`, where the host put them before, is read the same way.

What no project needs is removed: removing a project removes its folder under
`--work`; at start the host empties `upload/` and `mixdown/`; at start and
every five minutes the collector removes the folder of every project the
database no longer has, which catches a step that wrote after its project was
removed.

## A second server

A server next to the one of `pnpm dev`, which keeps its data in `storage/`,
takes its own `--database`, `--blobs` and `--work`; `--processing false` starts
no browser and runs no step. From `packages/server`:

```sh
cargo run --locked -- --listen 127.0.0.1:<port> --database <dir>/db/app.db --blobs <dir>/blobs --work <dir>/work --logs <dir>/logs --models storage/models --browser-bundle dist-browser --public <frontend build> --processing false
```
