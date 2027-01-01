# stereo-webxr

**[Open the viewer in Quest Browser](https://titusng.net/stereo-webxr/)** · [Try the eye chart](tests/eye-chart.jpg) · [Test results](TESTING.md) · [MIT license](LICENSE)

View full side-by-side (SBS) JPEG photographs from your headset in immersive VR. Pick loose photos, a ZIP album, or both. Each eye sees its own view of a single flat photograph anchored in the room. You can walk closer, lean sideways or change the viewing distance without changing the stereo pair.

Built for **Meta Quest 3** with Quest Browser, WebGL 2, WebXR Layers, WebAssembly SIMD and either Touch Plus controllers or hand tracking. The static site runs entirely in the browser. Photos, filenames and performance measurements stay on your device.

## View your first album

1. Open the [viewer](https://titusng.net/stereo-webxr/) over HTTPS in Quest Browser. Select **Add SBS photos or ZIPs**. If the picker hides ZIPs, choose **Browse all file types**. Further selections append to the album.
2. Face the direction where you want the photo to appear. Leave **Lower memory** unchecked for full detail, or check it to cap the workspace at 2048 × 2048 pixels per eye. Choose **Enter VR**.
3. Look **below the photo** to browse or **to its right** for distance and Exit VR. Point a controller and pull the trigger, or move your hand and rotate your wrist to guide the beam. Pinch your thumb and index finger once the button highlights.
4. Select **Exit VR** or use the Quest menu to leave. Your album and cursor survive exit. Re-entering applies the current memory setting. Reloading the page clears the album.

If you want to check eye order, save the [test chart](tests/eye-chart.jpg) to the headset and open it in the viewer. Cover one eye at a time. The left eye should see a mint **L** and the right an orange **R**. In each eye the arrow points up, the circle stays round and all four corner numbers are visible.

## Controls

<table>
<tr>
<td width="56%"><img src="docs/controls.png" alt="Simulated view of the stereo test chart at 3.6 m with navigation below and distance controls to the right"></td>
<td width="44%"><img src="docs/tracked-inputs.png" alt="Virtual hands and Touch Plus controllers rendered using simulated tracking poses"></td>
</tr>
</table>

| Action | How it works |
| --- | --- |
| Move the screen | **−** brings the photo closer. **+** moves it farther away. Each session starts at **3.6 m**, with 0.2 m steps and limits of 1–8 m. The distance carries across photos. |
| Browse one at a time | **Next** or right-controller **A** advances. **Previous** or **B** goes back. Both wrap. Holding a button advances once. |
| Jump through an album | Select a numbered square. The counter shows the exact photo and the mint square marks its group. No intermediate photos are decoded. |
| Recenter | Use the Quest system action. The next valid head pose establishes the new center and heading of the 2 × 2 m viewing area. |
| Return to file selection | Choose **Exit VR**. To reduce memory use for the same album, check **Lower memory** and enter again. |

The 20 squares run left to right in two rows of ten. A 15-photo album has 15 active squares and five disabled ones. A 40-photo album has shortcuts 1, 3, 5, …, 39. To reach 18, jump to 17 and choose Next. For more than 20 photos, the number on zero-based slot `i` is `1 + floor(i × total / 20)`. This keeps every shortcut useful even when the album size is not divisible by 20.

Both panels face you. Their centers stay **1.7 m from the midpoint between your eyes**. The navigation panel starts **4° below** the bottom of the visible photo. The distance panel starts **4° to the right** of its right edge. Gaps are measured between corresponding edge midpoints. The navigation panel measures 102 × 40.8 cm and the distance panel measures 47.6 × 27.2 cm. Your position, the photo aspect ratio and the distance setting determine where they appear. Turning your head alone leaves them in place. The panels fade when idle and return when you look or point toward them.

Virtual translation is limited to a **2 × 2 m horizontal square** aligned with your initial heading. You can move 1 m left, right, forward or back from the anchor, with at least 10 cm of clearance in front of the photo plane. Beyond these limits, the image follows only the excess translation. Eye height and head rotation remain unrestricted. This limits the virtual view only. Use the Quest boundary for your physical space.

The beam starts visually at your index fingertip. Both panels use the same aiming rule. Steering comes from the wrist, palm and an estimated shoulder position. You can curl your fingers to pinch without steering with the bending fingertip. The beam stays visible while you aim between panels. The highlighted target is held briefly as the fingertips close. Only a completed WebXR select fires a click. Tracking loss cancels the selection.

[Meta’s indirect interaction guidance](https://developers.meta.com/vr/design/indirect_interactions_bp/) describes pinch drift. The browser’s [emulated hand ray](https://developers.meta.com/vr/documentation/web/webxr-hands/) favors forward targets. For access to both the lower and right panels, [hand-aim.js](public/stereo-webxr/hand-aim.js) adapts [Ultraleap’s far-field experiments](https://docs.ultraleap.com/ultralab/far-field-ray-blog.html) to WebXR joint coordinates. It blends an estimated shoulder with an offset wrist, projects through a stable point relative to the index knuckle and smooths both positions using the [1€ filter](https://gery.casiez.net/1euro/). The blend gives the wrist **53.2%** and the shoulder **46.8%**, reversing the reference weighting. The anatomical offsets and filter defaults follow the [reference hand ray](https://github.com/ultraleap/UnityPlugin/blob/08ea531c78d70364ae13d3a02467bbcb6404d582/Packages/Tracking%20Preview/HandRays/Runtime/Scripts/HandRays/WristShoulderHandRay.cs) and [stable pinch model](https://github.com/ultraleap/UnityPlugin/blob/08ea531c78d70364ae13d3a02467bbcb6404d582/Packages/Tracking/Core/Runtime/Scripts/Utils/HandUtils.cs). Our palm reconstruction, timing and 220 ms preselection hold are specific to this implementation.

Controllers continue to use the headset’s WebXR pointing ray. The controller model follows the grip pose, so a natural grip can still point accurately. Idle hands, beams and controllers fade when away from the panels. If model loading fails, the pointer remains usable. The viewer does not request passthrough or camera access.

## Input contract

Each photo is **one upright, already aligned, full-resolution left-right SBS JPEG**. Both views use square pixels. Export with no EXIF orientation tag or orientation 1. Standard RGB and grayscale JPEGs are supported. Prefer sRGB because the decoder does not apply custom ICC transforms.

For a packed image of width `W` and height `H`, the left eye receives columns `[0, W/2)` and the right eye receives `[W/2, W)`. Both keep every row. The per-eye aspect ratio is `W / (2H)`.

| Packed JPEG | Each eye | Visible rectangle |
| --- | --- | --- |
| 6000 × 3000 | 3000 × 3000 | 5.00 × 5.00 m |
| 8000 × 3000 | 4000 × 3000 | 6.67 × 5.00 m |
| 7680 × 2160 | 3840 × 2160 | 7.62 × 4.29 m |

An even width gives a precise boundary but cannot prove stereo content or eye order. The viewer trusts the export. It never guesses from aspect ratio or filename, swaps eyes, trims padding, shifts disparity or invents depth. Half-SBS, top-bottom, separate eye files, mono conversion, panoramas and video are outside this format. Odd widths, malformed images and rotated exports produce a warning.

### Loose files and ZIPs

- File picker order is preserved. Each ZIP contributes one contiguous group. Inside it, full paths sort numerically and case-insensitively, so `2.JPG` precedes `10.jpeg`. Ties keep directory order. Duplicate basenames and repeated selections are valid.
- Use single-volume, unencrypted ZIP or ZIP64 with **Store** or **Deflate**. Store is a good default for already compressed JPEGs. Subfolders are included. Directories, AppleDouble files, `__MACOSX`, non-JPEG files and nested archives are ignored.
- The byte limit is **128 MiB per JPEG**, including both compressed and expanded entry sizes. The whole ZIP may be larger. The viewer checks entry bounds, output length and CRC. Archive paths are treated as text and nothing is extracted to disk.
- The page reports files received, eligible photos added and total photos. Cancel leaves the list unchanged. There is no application-level 100-photo limit, but a headset picker may return fewer files than selected. Append batches or select one ZIP. Header and decode errors can still surface after a photo has been counted.

## Design philosophy

### Preserve the photographer's stereo pair

A flat stereo photograph already encodes the difference between the two views. The viewer's job is to route those pixels accurately. It fits the complete single-eye picture into a box 5 m high and approximately 7.62 m wide. The original aspect ratio determines the visible rectangle even when the texture dimensions need rounding.

The first valid pose supplies position and horizontal heading. Near a vertical gaze, the rotated right vector supplies a stable heading. The photo stays upright at the captured eye height. Distance moves the entire rectangle along that heading. It never changes the source pixels, eye separation, field of view or physical screen size. Head movement changes perspective naturally.

### Keep the photograph in front and the controls out of the way

The photo occupies a dynamic `stereo-left-right` quad. A transparent projection layer carries the controls, loading indicator and tracked input models. The two panels share one texture. Each frame uses the visible image dimensions, excluding scratchpad margins, to position the panels. The [WebXR quad dimensions](https://www.w3.org/TR/webxrlayers-1/#xrquadlayer) are half-extents, so a quad height of 2.5 m places the bottom edge 2.5 m below center. Panel dimensions are full sizes. The angle to each panel center includes the panel’s angular half-size so that the nearest edge keeps the 4° gap. The same transforms drive drawing, ray hits and pointer beams. A pinch locks its starting target and activates once on a completed WebXR select, so small movements during release do not select another button.

The viewer snapshots each eye's viewport immediately. It respects valid adjacent eye rectangles. When a shared attachment reports duplicate or empty rectangles, verified packed dimensions can recover the two halves. Each eye samples its own complete texture exactly once. An ambiguous layout produces a diagnostic. Drawing one eye must never clear the other.

### Do work before the user needs it

| Stage | Work performed |
| --- | --- |
| Page load | Fetch local scripts, both worker implementations, model data and WASM. Compile the decoder. Once ready, an open tab can enter and re-enter without another HTTP request. |
| File selection | Index the selection, inspect up to four JPEG prefixes concurrently and cache dimensions. Compute **both** workspace plans in the background. Appending reads only the new headers. |
| Enter VR | Request the immersive session directly from the click. Wait for any unfinished scan, check device limits, choose the plan and allocate session resources. Decode only the requested photo. |
| Browse | Read one payload at a time. Decode in a worker, upload in batches and keep the previous photo visible until both eyes are ready. |
| Exit VR | Stop pending work, remove listeners, release GPU resources and terminate workers. Keep the file references, dimensions, plans and current position for re-entry. |

The reason for separating **planning** from **allocation** is that the picker gives us time to inspect an album, but the headset's memory should be committed only while viewing it. The initial page still needs a network connection. Offline re-entry assumes the loaded tab remains open.

### Reuse memory across the album

A single 48 MP RGBA8 image occupies 192 MB. Repeatedly allocating and deleting buffers of that size can cause stutter even when the count of live objects looks stable. The viewer allocates its large working buffers at VR entry and reuses them. The album index grows with the number of entries. Decoded image storage depends on photo sizes, not album length.

- **GPU workspace.** Compute the widest per-eye width and tallest height independently after the normal decode and device limits. They can come from different photos. With Lower memory checked, clamp each calculated dimension independently to 2048. A 4000 × 1500 workspace becomes 2048 × 1500. A 1600 × 1200 workspace stays 1600 × 1200. Photos still fit proportionally, so the first example displays a 2048 × 768 image. Unused margins are cleared and the quad's physical dimensions compensate for them.
- **CPU scratchpad.** Reserve the largest eligible JPEG byte length, one transferable output buffer bounded by the largest single packed pixel count and workspace, and a decoder arena sized from the largest estimated working requirement. The arena rewinds for each photo. It cannot grow during browsing. If a file exceeds the reserve, report it and continue.
- **Two GPU slots.** One pair of textures displays the current photo while the other receives the replacement. A single-photo album only needs one pair. The worker gets the pixel buffer back after upload. Motion, hover and distance changes never trigger a photo decode or upload.
- **Limit peak work.** The decoder emits 32-row strips. The first photo uploads up to 16 MiB per XR frame and later photos up to 8 MiB. Every active frame refreshes the dynamic quad from the cached textures. Runtime-owned attachments are acquired for the frame and released without deleting them.

Mixed aspect ratios can require a GPU workspace larger than any individual photo. Mipmaps, progressive JPEG coefficients, swapchains and browser copies can coexist. The WebAssembly instance has a 512 MiB ceiling and the filtered row ring has a 128 MiB limit. Lower memory reduces the output and texture budgets. JPEG input size is unchanged, and resampling itself can need extra working rows. No fixed allocation policy can control the browser's entire memory footprint.

### Keep resolution, filtering and distance independent

1. **Decode size.** Preserve native dimensions through **48,000,000 packed pixels**, inclusive. For larger inputs, scale proportionally, round the packed width down to an even integer and bound the height so the result stays under the cap. A 16000 × 6000 JPEG becomes 11312 × 4242. No smaller photo is enlarged to fill the workspace.
2. **One-time reduction.** Combine known limits before resizing. The C decoder feeds native scanlines through separable Lanczos3 filtering. Horizontal taps are clipped and renormalized within each eye. Vertical filtering uses a ring of rows. This prevents one eye from bleeding into the other. Native-size images bypass resampling.
3. **Texture minification.** Choose from the original dimensions. Through **24,000,000 pixels per eye**, use separate trilinear mip chains. Above that threshold use linear filtering without generating mipmaps, even after reduction. If mip allocation fails, try bilinear storage at the same resolution first.
4. **Presentation.** Hardware texture and viewport limits or an XR allocation failure may reduce the final layer size. The compositor controls final sampling. Moving the screen changes its apparent size without changing the resolution policy.

### Keep browsing responsive when something fails

The requested position and last successfully displayed photo are separate. Rapid navigation supersedes stale work. A generation check prevents a late result from replacing a newer selection or committing after exit. A damaged photo leaves the last good one visible and the cursor at the failed item so the next action can move past it. The page keeps up to 50 recent warnings.

A spinner appears slightly above the photo center while loading. A lost pose skips that frame. A reference-space reset reanchors once. The renderer isolates errors from XR calls, limits repeated draw retries and cleans up on session end or context loss. After leaving VR, expand **First photo** to see local timings for session startup, outstanding header checks, setup, reading, decoding and upload. The final timestamp measures draw submission, not the instant the headset displays the pixels.

### Keep the runtime small, local and measurable

This is an independent implementation built with JavaScript modules, WebGL 2 and WebXR. It uses no general-purpose 3D engine, remote album service, accounts, uploads, analytics or third-party runtime requests. Only bundled code runs in workers. The content security policy restricts network requests to the viewer's origin.

Keep file and session orchestration in JavaScript, CPU-intensive pixel work in C compiled to WebAssembly, and eye copies, lighting, skinning and pointer feedback on the GPU. Store checksums run in WASM. Deflate integrity is checked during inflation. Input geometry is packed at build time. The renderer reuses joint matrices and GPU buffers instead of parsing a scene or creating meshes every frame.

Performance changes should have a reproducible measurement and a correctness check. Compare output pixels as well as timings, count cumulative allocations as well as live objects, and test exit followed by re-entry on the same album. Desktop simulations can catch routing and ownership bugs. Only a headset can establish physical comfort, tracking accuracy, compositor behavior and sustained frame rate.

## Code map

| Area | Files |
| --- | --- |
| Entry page, gestures and album lifetime | [app.js](public/stereo-webxr/app.js), [album.js](public/stereo-webxr/album.js) |
| Header checks, workspace planning and worker protocol | [decode.js](public/stereo-webxr/decode.js), [jpeg-core.js](public/stereo-webxr/jpeg-core.js), [worker.js](public/stereo-webxr/worker.js) |
| JPEG scanlines, scratch arena, CRC and Lanczos3 | [scripts/jpeg.c](scripts/jpeg.c) |
| Screen geometry, shortcuts, input and session ownership | [geometry.js](public/stereo-webxr/geometry.js), [xr.js](public/stereo-webxr/xr.js) |
| Shaders, stereo copies, panel and tracked models | [gl.js](public/stereo-webxr/gl.js), [inputs.js](public/stereo-webxr/inputs.js) |

## Develop and test

The complete static runtime is checked into [public/stereo-webxr](public/stereo-webxr/). Use a current Node.js release (tested with 26.15.1), npm and Chrome for the browser tests.

```sh
npm ci
npm test
npm run dev -- --ip 127.0.0.1 --port 8791
```

Open [the local viewer](http://127.0.0.1:8791/stereo-webxr/). A desktop browser can test the picker and will explain why immersive entry is unavailable. Use HTTPS for the headset. In another terminal, run the browser suite and optional stress tests.

```sh
npm run test:browser
STRESS=500 npm run test:browser

# Optional synthetic fixtures require Python 3 and Pillow.
python3 tests/quest-fixture.py
QUEST_ALBUM=1 npm run test:browser
python3 tests/large.py
node tests/large.js
node tests/benchmark.js

# Requires quest.zip and about 1.5 GB of additional disk space.
python3 tests/startup-fixture.py
node tests/startup.js
```

The browser tests use Playwright, real WebGL 2 and simulated XR poses. Generated fixtures and screenshots stay in the ignored `test-results/` directory. See [TESTING.md](TESTING.md) for measurements, limitations and the headset checklist.

### Rebuild bundled assets

Ordinary viewing and local development do not require a rebuild.

| Command | Purpose |
| --- | --- |
| `npm run vendor` | Copy the pinned zip.js ES module, worker and license. |
| `npm run build:worker` | Bundle the decoder worker with esbuild after changes to its source or dependencies. The pretest check detects a stale bundle. |
| `npm run build:jpeg` | Verify and compile IJG 9f and the project decoder with Zig 0.14.1, WASM SIMD and a fixed memory ceiling. Requires curl, shasum and tar. |
| `npm run build:inputs` | Verify four pinned WebXR models, pack geometry and rigs, and reduce controller textures to 512 × 512. |

### Host your own copy

Serve `public/` over HTTPS with the `/stereo-webxr/` prefix intact. Serve WASM as `application/wasm` and the model package as `application/octet-stream`. Only viewer assets belong under the public root. Keep private media, credentials and generated tests outside it.

The [Wrangler configuration](wrangler.jsonc) is for the live site. **Change the Worker name, hostname and zone to your own before publishing a fork.** Keep the exact HTTPS launch route and the slash-delimited subtree. The exact path redirects to the directory index. Use the trailing slash for query links. A wider wildcard would capture sibling paths.

```sh
npx wrangler whoami
npx wrangler deploy --dry-run
npx wrangler deploy
```

Inspect the staged files and routes before the final command. Verify the redirect, every asset's bytes and MIME type, and unrelated paths after deployment. [tests/live.js](tests/live.js) targets the project site by default. Adapt its base URL for your deployment. The browser suite also accepts `VIEWER_URL` set to the launch URL without the trailing slash.

## License and credits

Original project code and documentation are available under the [MIT License](LICENSE). Bundled third-party components retain their own terms.

- [zip.js](https://github.com/gildas-lormeau/zip.js) 2.31.1 provides local ZIP reading under the [BSD 3-Clause license](public/stereo-webxr/vendor/zip-LICENSE.txt).
- This software is based in part on the work of the Independent JPEG Group. See the [IJG distribution terms](public/stereo-webxr/vendor/jpeg-README.txt). The build supplies a project-specific memory manager and scanline processing code.
- The hand and Touch Plus meshes come from [WebXR Input Profiles](https://github.com/immersive-web/webxr-input-profiles/tree/f4992299601614adbfefd398dc8e281556bb7444/packages/assets) under the [included MIT notice](public/stereo-webxr/vendor/inputs-LICENSE.txt). Device trademarks belong to their respective owners.
