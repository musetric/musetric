# onnxruntime's Transpose alone on an Adreno GPU

A page for one measurement, on a branch that is deleted after it. Nothing of the product uses it.

**Question.** [H14 of #1052](https://github.com/musetric/musetric/issues/1052#issuecomment-8035127076) keeps the largest constant of the lyrics decoder out of constant folding. An Adreno 660 then wrote wrong words, other ones in each run, so the product does it on Apple GPUs alone. The change makes every decoder step transpose a tensor of 51866 x 1280 in f16 on the GPU and multiply by the result. Is this Transpose wrong by itself on that GPU, or is it right and read too early by the MatMul?

## Run it

1. **Needed:** this branch after `pnpm install`, `adb`, and one Android device with USB debugging. No model and no network; nothing is installed on the device.
2. **Before:** the device cool (thermal status 0, best below 35 degrees at the skin), charging, its screen kept on, no other app at work.
3. **Serve:** `node adrenoTranspose/serve.js`. A folder of onnxruntime-web 1.31.1 as an argument adds that version. With several devices set `ANDROID_SERIAL`; it is not written anywhere.
4. **Open:** `adb reverse tcp:4766 tcp:4766 && adb shell am start -a android.intent.action.VIEW -d http://localhost:4766/`. The page starts by itself; touch nothing.
5. **It writes** `adrenoTranspose/reports/proof-<time>.txt` on the computer, line by line, so a crash loses nothing. The end has `==== VERDICT ====` and `END OF THE REPORT`. The whole file is the result.
6. **It stops by itself** after 20 minutes or at thermal status 2, and says so. If it says "heat not known", watch `adb shell dumpsys thermalservice` and close the tab at status 2. An Apple GPU needs 1 to 3 minutes.
7. **If the page dies** or the report stops growing for 3 minutes, keep what is there and let the device cool down before another try.
8. **The engine:** the browser may differ from the WebView the app uses. Note `versionName` of `adb shell dumpsys package com.google.android.webview`; the browser's own version is in the report.
9. **The control:** the same once on an Adreno 750, where the words were right.
10. **Afterwards:** `adb reverse --remove tcp:4766`, and Ctrl+C ends the server.

## What runs

Every value of the input tells its row and column, so a wrong value in the output names the place it came from. Each step runs 20 times:

- **Step 0:** the adapter, its limits and features, and the heat.
- **Step 1:** the Transpose alone, waited for and read back. **Step 2:** Transpose and MatMul in one graph, as in the decoder. **Step 3:** the Transpose, a wait for the queue, then the MatMul. **Step 4**, the control: the MatMul with a right input from the CPU.
- **Step 5**, only if step 1 is wrong: the Transpose by hand. `tile16.wgsl` follows `core/providers/webgpu/tensor/transpose.cc` of onnxruntime 1.30.0 (MIT license). The others change one thing each: `direct` has no tile and no barrier, `tile8` a tile of 8 x 8, `tile32` a tile of f32, and `word` writes two f16 as one u32.
- **Steps 1 and 2 again:** with 1.31.1 if it was given, then with 1.30.0 on the warmer device. 1.31.1 [refuses outside buffers](https://github.com/microsoft/onnxruntime/issues/33642) on a device given with the session, so the page hands it the same device as its default one.

The address takes `?five=1` (step 5 in any case), `runs=<n>`, `only=<steps>` and `plant=1` (wrong values put in by hand, which the verdict has to name).

## Our own shaders

`own.html` is a second page with the same server, heat rules and report (`reports/own-<time>.txt`): `adb shell am start -a android.intent.action.VIEW -d http://localhost:4766/own.html`. Seven things run 20 times each, with two inputs in turn, so that old values cannot pass for right ones:

- **A, C, F:** the FFT of `packages/fft` as Stems, the pitch line and the low band of Spectrum use it, there and, where the product does it, back, against a transform in double precision on the CPU. **B**, the control: 1024 samples, the only size here with groups of 64.
- **D:** the pitch line's `spectrum` pass alone, against the same formula on the CPU. **E:** `trackPitch` whole, with a tone and a glide.
- **H:** the shader of the Transpose with one thing changed at a time. **I:** the same exchange written like our shaders, with one thing changed at a time.
- **A128, A64, D128, ...** only if a step is wrong: the same with at most 128 and 64 invocations in a group.

The tolerances stand at the top of `own.js`. For a wrong step of H and I the report counts the wrong values by quarters of a group: who read, and who had stored the value.

## The last run: J, K and L

`own.html?only=J,K,L` runs only these, about two minutes. The fault is an old one of the Adreno 660, [the first entry of #975](https://github.com/musetric/musetric/issues/975#issuecomment-5851601325): with groups of 256, a shared array of 256, 384 or 512 floats is right, and 272, 288, 304, 320, 496 and 528 are wrong. H showed two things more. The `if` around the store is needed for it, and two places of the tile of 16 x 17 are hit: **(a)** the second half of a group reads zeros in place of what the first half stored (the tile's rows 0 to 7, columns 8 to 15), and **(b)** in some groups the values from the 256th on are zero for every reader (the tile's row 15 from column 1).

**A guess for the sizes and for both places.** The browser zeroes shared memory before the shader begins. Where the driver does not do it, [Tint uses a loop](https://github.com/google/dawn/blob/d61d773cac79bc61431ad0c5d11b1956e1e6dc89/src/tint/lang/core/ir/transform/zero_init_workgroup_memory.cc), in steps of the group's size, and one `workgroupBarrier()` after it. With 272 values only the invocations 0 to 15 go through that loop twice. If the GPU runs waves of 128, the first wave leaves the loop in two parts. If each part counts as an arrival at the barrier, the second wave is one barrier ahead from then on: it stores before the second round of zeroes is over (b), and it reads before the first wave has stored (a). With 384 values each wave leaves the loop as a whole. So the rule would be a multiple of 128 values and not of 512 bytes; the two differ for f16 and for pairs. Why it takes the `if`, the guess does not say.

Written before the run:

| J, in f16 where nothing else is said                                    | If the guess is right                                            | By the bytes            |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------- |
| as onnxruntime writes it; one row with a step of 17; in u32; 256 groups | wrong, (a) and (b)                                               | wrong                   |
| one row with 16 values never used; a barrier before the store           | wrong, (a) alone                                                 | wrong                   |
| one row with 240 values never used                                      | wrong, and mirrored: the first half reads zeros                  | wrong                   |
| rows 16 to 31 of 17 x 32                                                | wrong, (a), and (b) in the stored rows 14, from column 2, and 15 | wrong                   |
| 16 x 32 with an uneven loop of its own                                  | wrong, (a) alone                                                 | right                   |
| the form of 1.31.1                                                      | wrong, (a), and (b) in row 31 from column 1                      | wrong                   |
| a padding of 8, the mend that #975 names                                | right                                                            | wrong, but right in u32 |
| the form of 1.31.1 with a padding of 4                                  | right                                                            | wrong                   |
| the form of 1.31.1 with a padding of 8; 16 x 16; 16 x 32                | right                                                            | right                   |
| two arrays of 136 values, zeroed without a loop                         | right                                                            | wrong                   |
| arrays of 136 and 272 values, otherwise the same shader                 | wrong, (a) alone                                                 | wrong                   |
| no `if`; both barriers twice                                            | right                                                            | not said                |
| one group                                                               | not foreseen                                                     | wrong                   |

| K, one row, the store under an `if` | If the guess is right | By the bytes |
| ----------------------------------- | --------------------- | ------------ |
| 272 and 320 words                   | wrong                 | wrong        |
| 272 words without the `if`          | right                 | not said     |
| 384 words                           | right                 | right        |
| 320 pairs of words                  | wrong                 | right        |

**L** answers [#1146](https://github.com/musetric/musetric/issues/1146): the tiled FFT of `packages/fft`, 1024 to 65536 samples, against the same transform on the CPU as in A. Its groups are 4 x 64, and its arrays hold 160 values up to 2048 samples, 288 up to 8192, 544 up to 32768 and 1056 at 65536. If its groups are hit like those of 16 x 16, the guess expects the first two sizes right and the others wrong; by the bytes all are wrong.

After a wrong step the report adds which rows and columns of the tile were read wrong, by each half of the group. One step of J also writes down the size of the waves. The report begins with the driver's version, and with whether it has the extension that lets the driver zero shared memory by itself; if it has, the loop above is not there and the guess falls. Both come from `adb shell cmd gpu vkjson`, of which nothing else is kept.

## How to read it

| Seen                                             | Then                                                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| 1 wrong, the same places and values in every run | a wrong formula or a miscompiled shader, no race                                                |
| 1 wrong, the places or values change             | a race, old memory or heat; step 5 names the part                                               |
| 1 right, 2 wrong, 3 right                        | the order between the two dispatches                                                            |
| 1 right at first, wrong when warmer              | heat may be part of it                                                                          |
| 4 wrong                                          | the MatMul fails by itself; 2 and 3 tell nothing about the Transpose                            |
| Everything right                                 | this small graph does not show the fault; next is the real decoder with its Transpose read back |

20 right runs exclude, at 95 %, only a fault that comes in more than 14 of 100 runs.
