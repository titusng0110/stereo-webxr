# Stereo verification

The most recent measurements appear first. Earlier entries document regressions and their fixes. The panel position, controls, default distance and memory policy changed during development. See the [README](README.md) for current behavior and test commands.

## Stable hand aim during pinch

The previous approach followed the last finger segment. Curling the index finger could move the ray off its target before WebXR sent selectstart. This release keeps the visual origin at the fingertip while computing both panels’ targets from the palm, wrist and estimated shoulder.

Tests use synthetic joint sequences. They check that an isolated finger curl does not steer either hand, a 35 mm hand shift during closure preserves the original highlight, an unconfirmed hold expires, and tracking loss cancels selection. At simulated 72 and 90 Hz, filtering cut RMS displacement by more than half in the alternating ±3 mm jitter test and followed a deliberate movement in under 120 ms. Chrome tests bend the finger before selectstart, then move it toward Exit VR during the pinch. The requested photos alone should load. Verify real reach, stability and comfort on a Quest with both hands.

## Fingertip aiming

The visible beam and picking ray now start at the index fingertip, along the final finger segment. The geometry tests hold the tip still while rotating the finger to target each button with both hands. Chrome tests inspect the actual beam uniforms in both simulated eyes and check selection, pinch drift, tracking loss and idle recovery. Real Quest finger tracking still needs an on-device check.

## Hand aiming on both panels

The Quest user reported a tracked hand with no beam over the navigation panel. The previous beam depended on a hit from the browser’s emulated pointing ray. Hand picking and drawing now share a knuckle-based ray, with a visible guide while moving between panels.

All 34 Node tests passed. Both simulated hands reached all 25 targets with the head tilted toward either panel. In Chrome, the simulated browser ray was deliberately aimed at Exit VR while joint-based pinches selected Previous, Next and jump targets. Tests checked both eyes for a beam on a miss, cancellation on tracking loss, no repeat from a held pinch, no target change on release drift, and controller operation. The local 40-load run had no new texture allocations during browsing. Physical Quest tracking and aiming comfort still need an on-device check.

## Smaller apparent controls at 1.7 m

The default photo distance is 3.6 m. Both panels are 1.7 m away with 4° gaps. The physical panels grew by 13⅓% compared with the 1.2 m version. Their angular widths and heights decreased by 18.8–19.9%. The same model scale applies to pointing, hit testing and drawing without resizing the texture.

All 33 Node tests passed. Chrome tested the 3.6 m default on entry and re-entry, 3.8 m after pressing + and 3.4 m after pressing −. The simulated perspective preview verified 4° gaps within 0.1° at the midpoint and no overlapping photo pixels in either eye. Physical headset comfort still needs verification.

## Corrected photo edges on Quest

The first split-panel release put both panels over the picture on Quest. The preview shared the same incorrect assumption as the layout. Both halved the quad dimensions even though WebXR already measures them from the center to each edge. The correction keeps the original submitted photo dimensions and moves the panels outward.

The square chart at 3.8 m has a 2.5 m half-height and half-width. The independent projection check uses these bounds, tests for overlapping pixels from eye positions 32 mm either side of center, and measures the 5° gaps within 0.1° at the midpoint. Another check reads both eyes of the rendered photo in a larger padded quad. These are simulated views. The physical headset still needs a retest.

## Split controls and bounded movement

All 32 Node tests passed. Geometry checks cover the 1.2 m center distances, the 5° gaps between corresponding edge midpoints, every button target, heading changes, off-center eyes, wide and tall photos, and distances from 1 to 8 m. The translation tests check both axes of the 2 × 2 m square after rotating the anchor, the 10 cm minimum clearance from the photo plane and reset behavior.

The original perspective preview used an incorrect reference size for the photo. See the [corrected preview](docs/controls.png). Local and live Chrome tests passed with simulated XR for both eye buffers, controller and pinch selection, exit, offline re-entry and movement. The local run included 100 mixed loads and 31 photos in each memory mode. Texture counts stayed stable during navigation and all tracked GPU resources returned to zero after exit. All 21 HTTPS assets matched the local build.

On a headset, check panel comfort and pointing accuracy while leaning, particularly near the movement limits. The virtual square does not restrict real movement or change the headset's physical boundary.

## Tracked inputs, 3.9 m and startup performance

All 21 HTTPS responses matched the local bytes and expected MIME types. The page-level Chrome test waited for readiness on the published site, went offline, selected a Deflate ZIP, entered and exited simulated VR twice and recorded zero additional HTTP requests. Offline use requires that the page stays open.

All 30 Node tests passed. Real WebGL 2 with synthetic input poses verified both eye buffers, deformation, controller animation, tracking loss, fading and cleanup. Reviewed the skin-tone preview from `test-results/tracked-inputs.png`. The session tests checked 3.9 m at entry and re-entry, + to 4.1 m and − to 3.7 m. Local tests included both 31-photo memory modes, 100 mixed loads and eight large decodes. The final HTTPS run also passed 30 mixed loads. After exit, the tracked counts for textures, programs, framebuffers, vertex buffers, vertex arrays and depth buffers were zero.

### Where startup time went

Synthetic 150-entry archives used 733,489,914 bytes for Store and 687,430,296 bytes for Deflate. These are desktop Chrome stage medians across three runs, not headset measurements or total startup latency.

| Measurement | Before | Final |
| --- | ---: | ---: |
| Store header scan, local | 39.7 ms | 8.9 ms |
| Deflate header scan, local | 275.6 ms | 16.1 ms |
| Store decoder worker setup, HTTPS | 361.7 ms | 2.0 ms |
| Deflate decoder worker setup, HTTPS | 321.2 ms | 1.9 ms |
| First 6000 × 3000 image upload batches | 10 | 6 |

The HTTPS worker comparison isolates the change from network module imports at entry to code bundled at page load. Loading the page still costs network time. Header work begins after file selection. App timings show just the portion of the scan remaining at entry. In the final HTTPS test the median first-photo read and decode stages were 2.3 and 112.1 ms for Store, 19.5 and 109 ms for Deflate. The benchmark submits upload batches back to back. The headset spreads them across XR frames.

The C/WASM A/B benchmark compared the previous WASM from the earlier fixed-workspace build to this version using the same input and working limits. Median of four warm Node runs after one warm-up per module, with byte-for-byte identical output for both eyes in all three cases.

| Packed JPEG | Target | Before | Final |
| --- | --- | ---: | ---: |
| 12000 × 4000 | Native | 167 ms | 152.5 ms |
| 12000 × 4000 | 4096-wide | 390 ms | 278.5 ms |
| 16000 × 6000 | 48 MP cap | 941 ms | 691 ms |

The remaining physical checks are Quest frame timing, alignment of hands and controllers with the real devices, the XR runtime depth attachment, and first-photo latency with real headset storage. Expand **First photo** on the entry page after leaving VR.

## Hand input, album shortcuts and session-sized workspace

All 27 Node tests passed. Coverage includes all 25 panel targets at four headings, jump partitions from empty to 10,000 photos, disabled cells, direct and Deflate header reads, handling a damaged JPEG without replacing the arena, mixed aspect ratios and independent 2048-pixel axis caps. All eight large-image runs passed using the locked WASM arena and preallocated output.

Chrome with simulated XR verified both hands, pinch and hold, drift on release, controller selection, direct jumps, Previous/Next wrapping, disabled tiles, distance and exit. Local tests included 100 mixed loads and the 31-photo ZIP in both modes. The VR panel image is generated by the actual controls drawing code.

| Same 31-photo album | Normal | Lower memory |
| --- | ---: | ---: |
| Per-eye GPU capacity | 4000 × 3000 | 2048 × 2048 |
| Decoded output bytes | 96,000,000 | 33,554,432 |
| JPEG input bytes | 6,187,637 | 6,187,637 |
| WASM linear memory bytes | 9,895,936 | 10,289,152 |
| Photo texture creations during navigation | 0 | 0 |

Each session created one decoder worker, one photo quad and one transferable pixel buffer. Exit released all tracked GL resources. Re-entering with the same album and GL context in Lower memory mode created a fresh, smaller output buffer and texture storage. The JPEG input is unchanged and the resampling ring can increase WASM memory. These measurements exclude internal browser, ZIP, driver and compositor allocations.

The HTTPS redirect and all 16 files were verified. Physical hand tracking, comfort and memory pressure on the headset still need on-device testing.

## Right-side panel and Exit VR

Quest testing confirmed that the scratch-buffer build stopped the observed crashes. This update preserves that allocation path. All 24 Node tests passed, including button hit areas at four different initial headings. Chrome with simulated XR verified both eyes show the right-side panel and Exit VR, the old panel location is clear, the photo starts at 3.8 m, and + moves it to 4.0 m. Selecting Exit VR during a pending load cancelled it and preserved the cursor. Re-entry started at 3.8 m. The local 50-load stress test passed. The new position and button have not been tested on a physical headset.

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

On Quest 3 the viewport fix worked, but longer browsing sessions showed progressive lag. The revised build passed 21 Node tests, including incremental upload cancellation, row offsets, the 8 MiB per-frame transfer budget and controller hits at the new position. All eight large JPEG runs passed, including a check on every output row of each eye. The 12000 × 4000 baseline JPEG used 4,063,232 bytes of WASM linear memory plus a single 192,000,000-byte output buffer. This excludes file input, GPU allocations and browser overhead.

Chrome ran the following stress tests using real JPEG decoding, ZIP extraction and WebGL 2 with simulated XR input and swapchains. Each sequence cycled through loose and zipped photos, equal and changing dimensions, and a 4096 × 1025 image every 20 loads. The large threshold fixtures ran separately.

| Run | Loads | Decoder workers started | Photo layers created | Layers released including overlay |
| --- | ---: | ---: | ---: | ---: |
| Local | 500 | 16 | 275 | 276 |
| Live HTTPS | 200 | 7 | 110 | 111 |

Only one decoder worker was active at once. Every delivered pixel buffer detached after upload. After each change there were five live textures including the simulated XR targets, one program and one framebuffer. Texture count peaked at eight during transitions. All tracked GPU resources, simulated layers and decoder workers returned to zero on exit. This checks ownership and object lifetimes, not physical GPU memory use or frame rate on Quest.

Both eye buffers showed the lower panel, transparency at the former panel position and a spinner above center while loading. It cleared after commit. Physical headset performance and comfort still need verification.

All 16 HTTPS responses matched the staged viewer.

## Stereo viewport fix

A Quest 3 test reported an ambiguous viewport after the panel fix. The exact headset rectangles were unavailable. The viewer now snapshots each subimage and uses the packed color attachment size to resolve duplicate or empty viewports on a shared stereo-left-right quad. It still uses valid adjacent eye rectangles directly. Unresolved layouts report texture, viewport and request dimensions.

All 20 Node tests passed. Local and production Chrome tests cleared the destination between five WebGL chart comparisons. Adjacent eye rectangles, duplicate full-width rectangles, duplicate eye-width rectangles with and without attachment metadata, and empty rectangles with valid attachment sizes all matched the decoded reference in both eyes. The simulated session also exercised a smaller shared texture and a retry. A physical headset retest is pending.

The default local DNS resolver now works. The launch URL redirected to a 200 response and all 16 live assets matched the local release.

## Quest panel upload fix

The first release failed on Quest 3 with “Panel upload GL error 1280”. The old check ran after both runtime calls and a canvas texture upload, so it cannot identify which call produced the error. This revision checks runtime errors separately, uses the projection layer's default depth format, reads each view once per frame and uploads the panel as RGBA bytes. The shader premultiplies its alpha. Transient draw failures have a three-frame limit.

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
2. Lean, turn, then recenter. The photo should stay fixed until one new capture. Look down for navigation and right for distance and exit. Verify the gaps stay clear as you lean, change distance or move between landscape and portrait images. Try both controller rays and both hands. Confirm 3.6 → 3.8 → 3.6 m, Previous/Next, numbered jumps, disabled cells, one action per pinch and Exit VR. Check Lower memory and re-enter with the same album.
3. Test A/B wrap, holding a button, rapid changes, a broken entry, a new size, system exit during a load and re-entry. Check the headset's actual layer allocation, frame rate, memory pressure and fallback notices with high-resolution albums.
4. Record Quest Browser version. Compare a plain multiple-file input's FileList length with the viewer's received and eligible counts. Try 100 + 1 + 100 loose files and a 1,000-photo ZIP. The automated tests do not establish a Quest picker limit.
