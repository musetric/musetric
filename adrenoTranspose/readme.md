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
