# Stereo release verification

## Right-side panel and Exit VR

The user confirmed the scratch-buffer build stopped crashing on Quest. This update preserves that allocation path. All 24 Node tests passed, including button hit areas at four different initial headings. Chrome with simulated XR verified both eyes show the right-side panel and Exit VR, the old panel location is clear, the photo starts at 3.8 m, and + moves it to 4.0 m. Selecting Exit VR during a pending load cancelled it and preserved the cursor. Re-entry started at 3.8 m. The local 50-load stress test passed. The new position and button have not been tested on a physical headset.

The production browser checks passed and all 16 live assets matched the local files.

## Scratch-buffer release

The previous build still caused headset-wide stuttering after about ten photos on a Quest 3. Counting live objects did not measure how often they were allocated and discarded. This revision tracks cumulative allocations as well.

The generated local ZIP was 151,650,366 bytes with 31 JPEGs of 6000 × 3000 and 8000 × 3000 pixels. Individual files were about 4.6–6.2 MB. In Chrome, with real WebGL and a simulated XR runtime, two complete passes at native size produced these counts. The lower-memory comparison used one complete pass.

| Metric | Native | Lower memory |
| --- | ---: | ---: |
| Photo loads | 62 | 31 |
| Decoder workers | 1 | 1 |
| Decoded output buffers allocated | 2 | 1 |
| Stereo quad allocations | 2 | 1 |
| Total texture creations through photo 8 | 12 | 7 |
| Additional texture creations after photo 8 | 0 | 0 |
| Peak WASM linear memory in bytes | 8,781,824 | 9,109,504 |
| Tracked GL objects left after session exit | 0 | 0 |

Texture counts include simulated compositor targets. A separate 200-load mixed-size test passed with one worker. The chart test checked that a smaller image reused the larger GPU storage, preserved the correct pixels in each eye and cleared the margins. Both eyes showed the controls 78 cm below the initial eye position. All 23 Node tests passed, including repeated WASM arena rewinds with alternating sizes. Eight large JPEG decodes also passed. These checks do not measure the Quest browser's internal allocations, compositor memory, frame timing or headset stability.

All 16 published files matched the local viewer.

## Album performance and VR controls

The user confirmed the previous viewport fix on Quest 3 and reported progressive lag during browsing. The revised build passed 21 Node tests, including incremental upload cancellation, row offsets, the 8 MiB per-frame transfer budget and controller hits at the new position. All eight large JPEG runs passed, including a check on every output row of each eye. The 12000 × 4000 baseline JPEG used 4,063,232 bytes of WASM linear memory plus a single 192,000,000-byte output buffer. This excludes file input, GPU allocations and browser overhead.

Chrome ran the following stress tests using real JPEG decoding, ZIP extraction and WebGL 2 with simulated XR input and swapchains. Each sequence cycled through loose and zipped photos, equal and changing dimensions, and a 4096 × 1025 image every 20 loads. The large threshold fixtures ran separately.

| Run | Loads | Decoder workers started | Photo layers created | Layers released including overlay |
| --- | ---: | ---: | ---: | ---: |
| Local | 500 | 16 | 275 | 276 |
| Live HTTPS | 200 | 7 | 110 | 111 |

Only one decoder worker was active at once. Every delivered pixel buffer detached after upload. After each change there were five live textures including the simulated XR targets, one program and one framebuffer. Texture count peaked at eight during transitions. All tracked GPU resources, simulated layers and decoder workers returned to zero on exit. This checks ownership and object lifetimes, not physical GPU memory use or frame rate on Quest.

Both eye buffers showed the lower panel, transparency at the former panel position and a spinner above center while loading. It cleared after commit. Physical headset performance and comfort still need verification.

All 16 HTTPS responses matched the staged viewer.

## Stereo viewport fix

The Quest user reported an ambiguous viewport after the panel fix. The exact headset rectangles were unavailable. The viewer now snapshots each subimage and uses the packed color attachment size to resolve duplicate or empty viewports on a shared stereo-left-right quad. It still uses valid adjacent eye rectangles directly. Unresolved layouts report texture, viewport and request dimensions.

All 20 Node tests passed. Local and production Chrome tests cleared the destination between five WebGL chart comparisons. Adjacent eye rectangles, duplicate full-width rectangles, duplicate eye-width rectangles with and without attachment metadata, and empty rectangles with valid attachment sizes all matched the decoded reference in both eyes. The simulated session also exercised a smaller shared texture and a retry. A physical headset retest is pending.

The default local DNS resolver now works. The launch URL redirected to a 200 response and all 16 live assets matched the local release.

## Quest panel upload fix

The first release failed on a user's Quest 3 with “Panel upload GL error 1280”. The old check ran after both runtime calls and a canvas texture upload, so it cannot identify which call produced the error. This revision checks runtime errors separately, uses the projection layer's default depth format, reads each view once per frame and uploads the panel as RGBA bytes. The shader premultiplies its alpha. Transient draw failures have a three-frame limit.

All 18 Node tests passed. Both the local and production Chrome runs injected real WebGL INVALID_ENUM errors during simulated XR layer setup, subimage acquisition, the first panel upload and the first draw. After recovery, readback confirmed visible panel pixels and transparent surroundings in both eyes. Three consecutive app draw failures correctly ended the session with a specific diagnostic. Physical Quest verification of this revision is still pending.



## Initial release

### Automated checks

All 17 Node tests passed. They cover mixed selections, duplicate names, stable ordering, Store, Deflate, ZIP64, validation failures, cancellation during Deflate and re-reading, lazy access to entry 101 in a 1,000-entry ZIP, additive batches of 100 + 1 + 100, 1,000-item traversal and wraparound, stale loads, geometry, distance, input edges, stereo viewports, JPEG validity, Lanczos3 pixel comparisons, WebGL calls and mip allocation fallback.

Eight large **real JPEG** decodes passed with the same WASM as production. The direct and zipped forms both produced the following results with a 16384 pixel limit.

| Packed input | Output for both sources | Source minification |
| --- | --- | --- |
| 12000 × 3999 | 12000 × 3999 | Trilinear with mipmaps |
| 12000 × 4000 | 12000 × 4000 | Trilinear with mipmaps |
| 12000 × 4001 | 11998 × 4000 | Bilinear |
| 16000 × 6000 | 11312 × 4242 | Bilinear |

The 8192 × 2731 hardware fit was verified mathematically. The large cases above exercised the CPU decode and resize path. GPU filter decisions used small real textures with each original dimension supplied to the policy.

### Desktop browser and visual checks

Chrome 159 on macOS passed the local Wrangler and live HTTPS runs. The test used WebGL 2 with software rendering available. The actual headset compositor was absent.

- Reviewed the desktop entry layout at 1200 × 800 and the narrow layout at 375 × 812. Confirmed empty and populated counts, repeated selections, unsupported-device guidance, disabled VR entry and no horizontal overflow.
- Reviewed the [generated chart](tests/eye-chart.jpg) with distinct L/R marks, offset upright arrows, circles and four labeled corners. Read back every RGBA channel after WebGL drawing through adjacent per-eye and shared full-width viewports. Both matched the decoded source within one unit. Verified identical loose and Deflate worker output.
- Checked actual texture filters and counted two mip generations at and below the threshold and zero above it. Simulated delayed layer activation, a missing pose, A held through a bad file, same-size reuse, a smaller runtime target, a distance click with no re-upload, reset, exit during loading, re-entry with A held and synthetic context loss. The re-entry test found and verified a fix for a phantom press.
- Chrome recorded 42 same-origin viewer GETs in the final run with no upload, third-party request or test filename in any URL. The test instruments the browser page and uses synthetic files only.

### Production

- [Launch URL](https://titusng.net/stereo-webxr) returned 307 to [the directory](https://titusng.net/stereo-webxr/), which returned 200. All 16 static responses matched the local release bytes and MIME types, including the ZIP worker, decoder worker and WASM.
- Before DNS setup the apex did not resolve. After adding the proxied placeholder, the homepage, `/robots.txt` and `/stereo-webxr-other` returned 522 both before and after the Worker release. No homepage or origin was configured. The existing subdomain was untouched.
- Cloudflare and Google DNS over HTTPS both resolved the launch URL and curl returned 200 after the redirect. The local resolver still returned an empty A response at verification time. Chrome and the byte checks used the public DNS addresses with the original hostname and HTTPS certificate verification.

## Quest 3 checks still needed

Retest VR entry on a physical Quest after reloading the page. Start with the chart before evaluating image quality.

1. Copy [eye-chart.jpg](tests/eye-chart.jpg) to the headset. Open the live viewer in Quest Browser. Add the chart both loose and in a ZIP. Cover one eye at a time. Left sees L, right sees R. Check upright arrows, round circles and every corner on both entries.
2. Lean, turn, then recenter. The photo should stay fixed until one new capture. Look 50° right and try both controller rays. Confirm 3.8 → 4.0 → 3.8 m, clamps at 1 and 8 m, hover, fade and Exit VR.
3. Test A/B wrap, holding a button, rapid changes, a broken entry, a new size, system exit during a load and re-entry. Check the headset's actual layer allocation, frame rate, memory pressure and fallback notices with high-resolution albums.
4. Record Quest Browser version. Compare a plain multiple-file input's FileList length with the viewer's received and eligible counts. Try 100 + 1 + 100 loose files and a 1,000-photo ZIP. The automated tests do not establish a Quest picker limit.
