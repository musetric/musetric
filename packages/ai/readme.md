# @musetric/ai

Audio AI package: the browser executor bundle for the gpu page and the shared
model/runtime code it loads. It has no node API.

The executor bundle (`src/service`, entry `browserEntry.ts`) runs on a hidden
executor page hosted by the rust core: it takes jobs over the core's
websocket, fetches model files from the core's model cache over http, runs
them with `onnxruntime-web` and uploads the results.

It serves separation (a Mel-Band RoFormer core whose two masks give the vocals
and the backing vocals in one pass), transcription (Whisper large-v3 turbo
through `@huggingface/transformers`), chords, rhythm and key (S-KEY), all on
WebGPU except the key, and the pitch of the lead, its line and its range, from the
pitch tracker of `@musetric/spectrogram`, without a model. The line is one whole
number of cents every 10 ms from the start of the song, A4 at 6900 and 0 where
nobody sings.

## Rules

- The [pin](https://github.com/musetric/headquarters/blob/main/practices/models.md#pins)
  of each model, with the values its graph is run with, is the `pin.json` next
  to its runtime in `src/runtime`, read by every runtime: the host embeds it,
  and `pnpm --filter @musetric/ai check:models` checks it against Hugging Face.
- The package does not depend on `@musetric/api`; the types of its results
  are declared next to the code that builds them.
- Sessions whose tensors meet, such as Whisper's `cross_kv` graph and its
  decoder, ask `getMusetricWebGpuDevice` (`src/runtime/webgpuDevice.ts`) for
  the same `subgroups` flag; Whisper asks without it (`whisperDeviceOptions`).
- Whatever serves model files to the executor sends `content-length`.
- `src/runtime/whisper` calls `model.generate` only on windows it cuts itself,
  `windowsPerBatch` at a time, never on the pipeline's long-form chunking, and
  with the language `resolveLanguage` picks once per track
  (`src/transcription/transcribePipeline.ts`).
- It is the executor of [the product](https://github.com/musetric/headquarters/blob/main/product.md#how-it-is-built): the Web
  Lock `musetric-executor` (`src/service/browserExecutor.ts`) keeps one
  network running at a time, and S-KEY is its one model on wasm.
- A GPU defect is fixed by rewriting the graph, never by a CPU fallback
  ([principles](https://github.com/musetric/headquarters/blob/main/principles.md)).
- The WebGPU device is created here and handed to `onnxruntime-web`, and
  `src/runtime/gpuPacer.ts` paces its queue: it lets about 16 ms of GPU work
  wait in it, unless a model sets its own budget, and waits for every
  submission where one alone takes longer, so that a long queue of GPU work
  neither freezes a phone nor keeps the screen waiting
  ([#956](https://github.com/musetric/musetric/issues/956) H2, H4);
  `onnxruntime-web` is not patched for it.
- The logic of separation around its core, the plan of 11 s windows every
  8 s, the fold of their overlap, the stems with their peaks and the state of a
  checkpoint, is `src/separation`, one implementation for the app and the site
  ([#1265](https://github.com/musetric/musetric/issues/1265)). It keeps only
  the overlap still open, so its memory does not grow with the track; in the
  app it reads the mixture from the host by byte range and sends each unit's
  finished stems and state, which the host stores without reading. A change to
  the plan or the fold bumps `stateVersion` in `separationState.ts`, so that a
  checkpoint of the old one starts over.
- The vocal separation core runs as one graph, not in stages: its heavy
  projections, split into rows at export, keep the phone responsive with an
  identical output ([#957](https://github.com/musetric/musetric/issues/957) H7).
- Transcription stays on `@huggingface/transformers` and is not rewritten onto
  `onnxruntime-web`: the library holds the code that reached today's quality,
  from the tokenizer to the word times. Its price is its cache layout, reaching
  into its internals for the pacer, and a pinned version.

## The separation entry

`@musetric/ai/separation` is what the site runs to separate a song in the
visitor's browser, with the same code as the app
([#1115](https://github.com/musetric/musetric/issues/1115)). It is published
to npm as one bundle, `dist/library/separation.js`, that carries the code of
`@musetric/fft` and `@musetric/utils`, so that only `@musetric/ai` is
published. `onnxruntime-web` and `@huggingface/transformers`, which
transcription runs on, stay peers at the versions of the catalog.

- `separationSupported` says whether the browser has a WebGPU adapter with the
  storage buffers the core needs, before anything is downloaded.
- `separationModelFiles` gives the URL of each model file on Hugging Face at
  the pinned revision, with its size and SHA-256. The caller downloads and
  caches them, and `loadSeparationModel` checks them against the pin before
  it builds the core, then releases their bytes.
- `separateTrack` takes `separationTrack`, a source of the mixture at its
  sample rate, and a commit that stores each unit's stems.
- `warmUpOrt` runs a small graph through `onnxruntime-web`, then waits as
  long as it is told. WebKit compiles onnxruntime's wasm on its first runs; on
  an iPhone that compile beside the core's session creation takes the page
  past its limit, so a page in WebKit warms up before `loadSeparationModel`,
  as the iOS executor does
  ([#1362](https://github.com/musetric/musetric/issues/1362)).
- The caller points `onnxruntime-web` at its wasm, since the package does not
  bundle it.

The package carries `license.md` and the project's `thirdPartyNotices.md`,
with the notice of BS-RoFormer, whose Mel-Band RoFormer architecture and model
contract the separation follows, and those of the models it runs.

## Parity run

```sh
pnpm --filter @musetric/ai measure:parity all --devices pc,<name>=<adb serial>
```

It follows each step from the model author's torch code to the executor on
the desktop Chrome and on each phone over `adb reverse`, and writes
`tmp/parity/report.md`; without a stage it prints its stages and options. Run
it by hand when a model, its pin or `onnxruntime-web` changes, never in CI.

- The references come from `musetric-parity` of
  [musetric/lab](https://github.com/musetric/lab), the cases from
  `scripts/parityCases.json`.
- Each boundary is scored against `scripts/parityChecks.json`; a phone must
  stay within `marginDb` of the desktop.
- The `lines` cases run the whole transcription step on one voice in the lab
  and in the app and compare the words and the line breaks, ignoring case and
  punctuation; `lines.text` holds the app's lines as code points. They differ
  where the app's quantized encoder hears otherwise than the original one.
