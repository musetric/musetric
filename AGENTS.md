# Musetric

## Context

- This repository is a pnpm monorepo. Node comes from `.node-version` and pnpm from `packageManager` in `package.json`, through corepack.
- Prefer existing pnpm scripts from the root or the target package `package.json`; use free-form commands only when no script exists for the required action.
- Follow the existing ESLint and TypeScript config. Do not fight it.
- The rules of the organization apply here and are not repeated: the [code](https://github.com/musetric/headquarters/blob/main/practices/code.md) of every repository, [what may be said about audio](https://github.com/musetric/headquarters/blob/main/practices/public-texts.md#material) and the other [practices](https://github.com/musetric/headquarters/blob/main/AGENTS.md#map). The rules below are this repository's own.

## Repository Map

- Musetric is split into a web app, a Rust host, audio-processing modules, and shared infrastructure packages.
- `packages/frontend`: the main React application.
- `packages/app`: the Tauri shell for desktop, Android and iOS; it links the Rust host and runs the frontend in a WebView. [Its commands](packages/app/readme.md#commands) build and start it on each platform.
- `packages/engine`: the audio engine the frontend drives: decoding, playback, recording sessions, calibration and the spectrogram, orchestrated in one state.
- `packages/transport`: the page's part of the engine's position and transport, the playhead's value, its presenter and the session machine, with no DOM and no AudioWorklet in its TypeScript `lib`.
- `packages/audio`: browser-side audio: decoding, recording, calibration and waveform, with workers and worklets.
- `packages/ai`: AI/WebGPU runtime code for source-separation and model-backed audio processing.
- `packages/dsp`: audio decoding, resampling, encoding, loudness, peaks, stretch, the renderer that plays and exports a song and the core of the player in Rust: a member of the host's Cargo workspace that the host links natively, built to WebAssembly as the npm package `@musetric/dsp`.
- `packages/nativeEngine`: the native audio engine of the apps, the crate `musetric-native-engine`: the player's core of `packages/dsp` on the audio thread of the platform's output, a member of the host's Cargo workspace.
- `packages/fft`: the WebGPU FFT, its inverse and window functions.
- `packages/spectrogram`: the frequency spectrogram and the pitch line on WebGPU.
- `packages/cqt`: recursive WebGPU constant-Q transform driven by a caller-supplied plan.
- `packages/interaction`: pointer and viewport gestures: drag, inertia, pinch, seek and follow scrolling.
- `packages/api`: shared API contracts and client/server integration helpers.
- `packages/utils`: low-level shared utilities used across packages.
- `packages/spa-router`: shared SPA routing utilities.
- `packages/eslint-config`: the repository ESLint rules.
- `packages/checks`: repository checks published to npm for the other repositories of the organization: English letters only, the paths of the notices, markdown links, comments, and the dependencies of `package.json`.
- `packages/performance`: performance-focused playground and measurement app for audio work.
- `packages/measure`: measurements of recording and playback on a real device: the code a measure build of the app carries, and the commands that call it.
- `packages/script`: build tooling shared by the packages, such as the favicons plugin and the notices plugin.
- `packages/server`: the Rust host: http api, storage, processing queue and gpu executor, a self-contained Cargo workspace with its own toolchain pin and lockfile.

## Ground Rules

**Files**

- Use `camelCase` for directories and non-component files, and use `PascalCase` for every React component, including both the component identifier and the file that defines it.
- Keep product `src` to product code. Scripts and their helpers, tests, test fixtures and test helpers, benchmarks and measurement code live in `scripts/` or in `__test__` folders, and product code never imports from them. A measurement point stays in product code only as the smallest hook a measure build needs, behind its build flag; whatever drives or reads that hook lives in `__test__`.

**Imports And Exports**

- Re-export only when an `index` file is needed as a module entrypoint; use `export * from ...` for flat entrypoints or `export * as namespace from ...` for intentional conceptual isolation, and do not re-export from any other files.
- When importing from a folder that has an `index` entrypoint, prefer the folder entrypoint over importing an internal file through the folder boundary.
- Import local modules with the `.js` extension, never `.ts`, and do not enable `allowImportingTsExtensions`. A script that `node` runs directly stays in one file.
- Keep a type shared with heavy code in a small module without dependencies, also when it is imported only as a type.

**Types**

- Do not inject global type declarations or package type declarations into ordinary source files.
- The only exception is narrow `declare module '...'` augmentation required by a library's extension model at a concrete integration point.
- Runtime-wide type changes must be introduced through files and boundaries intentionally included by the relevant tsconfig.

**Callbacks**

- Write callback implementations inline in API objects with callback fields or handlers, and inline in React JSX props.
- Do not extract callbacks for trivial direct logic, even when the same small code is repeated; extract a callback only when it hides non-trivial complexity or defines a reusable domain entity.

**Components**

- Do not add component layers: a new component must own real state, logic, or a domain entity, not just forward props to another component.
- Keep a component in the folder of the feature that renders it; do not lift it into shared folders such as `components/` or build a generic abstraction for one concrete use.
- Build markup from Material UI components. Do not write raw DOM elements such as `div`, `span`, or `p` in JSX; use a plain React DOM element only in extreme necessity, when no Material UI component can do the job.
- Use Material UI components directly where they are rendered. Do not wrap them in project components or shared `sx` and prop presets, such as a custom button or a captioned icon button.
- Do not introduce unnecessary Material UI customization. Prefer the built-in variants, spacing, and visual design by default, but preserve existing behavior and established UI output when custom styling is already serving a real purpose.
- When a Material UI component already exposes a dedicated prop for a layout or visual option, prefer that prop over `sx` only if the result stays behaviorally and visually equivalent; use `sx` whenever it is needed to preserve the current result or to express styling that the component props do not cover.
- Do not add `minHeight` or `minWidth` without extreme necessity.
- A box that holds things owns its padding and the `gap` between them; what lies inside has no margin and does not know its neighbours. The room a finger needs lies over the page, through `::after`, and is not a distance. The edge of the song's page, the gap between its blocks and the gap inside a group are one number each, in `packages/frontend/src/pages/project/pageDistances.ts`.

**Shaders**

- A value that a caller may change reaches a shader through its `params` uniform, never through the shader's text. An interpolation in a WGSL template carries only what the compiler needs before the shader runs: shared WGSL code, binding indices, array sizes, and the counts that unroll code.
- Every dispatch in one submit reads its own `params` slot, through a dynamic offset (`dynamic-uniform` in `packages/spectrogram/src/common/computeBufferEntries.ts`) or a bind group per slot (`packages/fft/src/fourier/slotCache.ts`).

## Runtime Boundaries

- Runtime boundaries are defined by `tsconfigs/` and each package `tsconfig.*.json`.
- `tsconfig.src.json`: regular package source code in that package's default runtime context; must extend `tsconfigs/base.json`.
- `tsconfig.script.json`: package-local tooling and Node.js script files that are not package runtime source code.
- Use a more specific boundary only when the code belongs to a narrower runtime than `tsconfig.src.json`.
- `*.es.ts`: portable ES code safe for any runtime boundary in the repository.
- `*.cross.ts`: code shared by multiple runtimes, but not guaranteed safe for every runtime in the repository.
- Prefer `*.es.ts` over `*.cross.ts` when that is possible without breaking the file's core purpose.
- `*.dom.ts`: browser DOM code.
- `*.worker.ts`: Web Worker code.
- `*.worklet.ts`: AudioWorklet code.
- `*.node.ts`: Node.js code.
- `__test__`: test-only folder.

## Before Finishing

If code was changed, run the relevant repository-root scripts before finishing.

- `pnpm check:unused`: detect unused files, dependencies, and exports.
- `pnpm check:ts`: TypeScript checks across the monorepo.
- `pnpm fix:lint`: lint checks with automatic fixes; before a pull request, lint the changed files once without the cache.
- `pnpm check:deprecated`: uses of deprecated APIs, from TypeScript's own diagnostics through its API, in place of a lint rule.
- `pnpm fix:translations`: update translation extraction results.
- `pnpm fix:format`: apply repository formatting.
- `pnpm check:rust`: Rust formatting, Clippy, and tests, and Clippy of the native engine and the app, as they ship and with the `measure` feature, when `packages/server` was touched. It reads only the code of the system it runs on, so CI runs that Clippy and the tests of the native engine on macOS and Windows as well; on a draft pull request it leaves macOS out, and `check-rust-quality` stays red until the pull request leaves the draft.
- `pnpm --filter @musetric/server check:rust:android`: the same Clippy for Android, when their Rust code was touched, with the target `aarch64-linux-android` added by `rustup`. The crates that build C take the clang of the NDK from `CC_aarch64_linux_android` and `AR_aarch64_linux_android`, as the step of `.github/actions/rustQuality` sets them.
- `pnpm --filter @musetric/server check:rust:ios`, on a Mac with Xcode: the same for iOS, with the target `aarch64-apple-ios`. It takes `IPHONEOS_DEPLOYMENT_TARGET`, the `minimumSystemVersion` of `packages/app/src-tauri/tauri.ios.conf.json`, from the environment, as the step of `.github/actions/rustQuality` sets it.
- `pnpm test`: the tests of every package.
- `pnpm check:deps:dupe` and `pnpm check:deps:security`, when dependencies changed: `catalog:` for every external version, `dependencies` only in the packages that `checks.deps.except` of the root `package.json` lists, and the peers of the workspace packages, which `musetric-deps` of `@musetric/checks` checks, duplicate versions in the lockfile, which `pnpm fix:deps:dupe` fixes, and advisories of high severity; one that no release can fix yet goes to `auditConfig.ignoreGhsas` of `pnpm-workspace.yaml`, with its reason in the commit that adds it.
- `pnpm check:deps:security:rust`: every advisory against `packages/server/Cargo.lock` in the OSV database, which holds those of GitHub and RustSec, through the global osv-scanner binary at the version `.github/actions/baseQuality` pins. CI runs it on every pull request, since a new advisory needs no change of ours; one that no release can fix yet goes to `packages/server/osv-scanner.toml` with its reason.
- `pnpm check:notices:crates` and `pnpm check:notices:packages`, when dependencies changed: the licenses of the Rust crates and npm packages compiled into each build, which `pnpm fix:notices` writes into the `notices` folders of `packages/app` and `packages/dsp`, through the global cargo-about binary at the version `.github/actions/rustQuality` pins and the notices plugin of the app's Vite builds; a license missing from `accepted` of `packages/server/about.toml` or from `allowedLicenses` of `packages/script/src/noticesPlugin.ts` fails them.
- `pnpm check:english`, `pnpm check:notices` and `pnpm check:links`: letters outside English, files the notices name that are gone, and links that do not resolve; a file where another language is part of its meaning goes to `checks.english.except` of the root `package.json`.
- `pnpm check:comments`: comments and docstrings in any language, beyond tool directives and `@see`, `@todo` and `@fixme`; third-party code goes to `checks.comments.except` of the root `package.json`.
- `pnpm check:dupe` and `pnpm check:editorconfig`: duplicated code and editor settings, through the global jscpd and editorconfig-checker binaries at the versions `.github/actions/baseQuality` pins.
