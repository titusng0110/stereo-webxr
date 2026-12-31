# Stereo

[Open Stereo in Quest Browser](https://titusng.net/stereo-webxr) on Meta Quest 3. The viewer shows a flat, room-anchored stereoscopic photo in immersive VR. It requires HTTPS, WebGL 2, WebXR Layers and either Touch Plus controllers or hand tracking.

## View an album

1. Choose **Add SBS photos or ZIPs**. Each JPEG must be an upright, already aligned, full-width side-by-side pair with the left view first. Each half keeps all rows and square pixels. A 6000 × 3000 photo produces two square views.
2. Select any mix of JPEGs and ZIPs. **Browse all file types** helps when the picker hides archives. Add more batches to append them. The count reports eligible entries. After each selection the viewer starts reading the new JPEG headers and calculates both workspace sizes in the background. Full decoding and ZIP integrity checks happen on demand. Reloading clears the list.
3. For less memory use, check **Lower memory** to limit each eye to 2048 × 2048 while preserving aspect ratio. Leave it unchecked for the original 48 MP packed policy. Choose **Enter VR**, facing where you want the photograph. The screen stays put as you move. Recenter with the Quest system to capture a new anchor.
4. Look **65° right** at eye level. Aim a controller and pull the trigger, or point with either hand and pinch your thumb and index finger. Hand tracking is optional and needs to be enabled on the headset. Pinching locks the target at the start of the gesture. The viewer activates it once on a completed WebXR select.
5. Use **Previous** and **Next**, or the right controller’s **B** and **A** respectively. Both wrap. Choose a numbered square to jump directly to a photo. The 20 squares run left to right in two rows of ten. With up to 20 photos, unused squares are disabled. Larger albums use the first photo of each group, given by `1 + floor(slot × total / 20)` for slots 0–19. In a 40-photo album, for example, both 17 and 18 highlight 17. The counter always shows the exact position.
6. Use **−** and **+** to move the screen in 0.2 m steps. Each session starts at 3.9 m and stays within 1–8 m. Select **Exit VR** or use the Quest menu to return to the album. Re-entering preserves the album and cursor and applies the current Lower memory setting.

### Startup

Page load fetches both worker implementations, the WASM code and the model package from this site. WASM compilation can overlap file selection. Once the page reports that it is ready, no HTTP fetch is needed for entry or re-entry while that tab stays open. The ZIP worker is embedded in zip.js. The decoder worker runs from the locally bundled source using a short-lived Blob URL. No user file is executed. VR entry still requires the immersive session, device checks, workspace allocation and first photo decode. If selection is still being inspected, entry waits for the same scan. Cached plans are checked against actual device limits and adjusted if the runtime reduces the layer.

### Tracked hands and controllers

The viewer renders warm skin-tone hands using Quest joint poses, and Touch Plus controllers using grip poses. It stays in immersive VR with a dark background and does not use passthrough or camera access. Each model appears when tracked, fades after three seconds of inactivity and returns on movement. Aiming at the panel shows a beam and reticle. Pinching highlights the thumb and index finger. The renderer uses standard WebXR tracking, so availability depends on the active input sources. The pointer still works if model loading fails.

After leaving VR, expand **First photo** for a local breakdown of the time from the Enter VR click to the first photo draw submission. It includes session startup, outstanding header work, setup, reading, decoding and upload. The browser does not expose the exact time the headset displays those pixels. No timing data is transmitted.

The panel faces you and stays anchored in the room. Recentring moves both the photo and panel to the new heading. Look toward the panel or aim at it to bring it back after it fades. A ring just above the photo center spins during entry and loading. The previous good photo stays visible during decoding and GPU upload.

A bad image leaves the previous good photo visible. The counter tracks your position, including failed entries. Select another photo to continue. The page keeps up to 50 recent warnings until reload.

All photo processing runs on your device. The server delivers static files only. There are no accounts, uploads, remote albums, analytics or external runtime dependencies. Workers and the decoder are served from the same origin. Filenames appear in local text messages only.

## Files and limits

- Extensions are case-insensitive. ZIPs occupy their picker position and use stable, numeric, case-insensitive ordering by full path. Duplicate names and repeated selections are allowed. Subfolders are included. Nested archives, macOS metadata and non-JPEG entries are skipped.
- Use ordinary single-volume ZIP or ZIP64 with Store or Deflate. Store avoids recompressing JPEGs. Encrypted entries are unsupported. Each loose file and each compressed and expanded entry must be at most 128 MiB. The archive can be larger. Only short prefixes are needed for typical header checks. Complete payloads are read on demand, checking bounds, size and CRC. The Store checksum runs in the WASM worker and Deflate checksums are verified during inflation.
- Export standard RGB or grayscale JPEGs with even packed width and missing or normalized EXIF orientation. Prefer sRGB. The decoder does not apply custom ICC transforms. The viewer trusts eye order. It cannot detect mono, swapped, half-width, top-bottom or misaligned images.
- The output target is the original packed size through 48,000,000 pixels inclusive. Larger images use an even-width proportional fit. A local WebAssembly build of IJG JPEG reads native scanlines. Horizontal and vertical Lanczos3 passes normalize clipped taps separately per eye, using a ring of filtered rows. Known hardware limits are combined before filtering. A later retry starts again from the JPEG.
- Original sizes through 24,000,000 pixels per eye use independent trilinear mip chains. Larger inputs use bilinear filtering without mipmaps. A failed mip allocation retries bilinear at the same size first. The XR compositor controls final sampling.
- Physical size uses the original per-eye aspect inside a 3.81 × 2.5 m box. Distance only changes the transform. Two source textures feed a dynamic stereo quad. A transparent projection layer draws controls. The active image and one replacement are the only photo resources needed. Navigation cancels stale requests.
- The viewer checks JPEG headers four at a time and caches dimensions with the album. Enter VR waits only for unfinished checks. The two cached plans use the largest per-eye width and largest height independently, even when different photos supply them. Lower memory clamps each of those two values to 2048 without increasing smaller values. A 4000 × 1500 eye workspace becomes 2048 × 1500, while its photo fits proportionally at 2048 × 768. Empty margins are cleared and the quad dimensions compensate to preserve the intended physical image size. Mixed shapes can make the GPU workspace larger than any individual photo.
- Startup reserves the largest JPEG byte length, one decoded RGBA buffer bounded by the largest single packed pixel count and the workspace, a fixed WebAssembly arena sized for the largest estimated decoder requirement, one stereo quad and up to two GPU texture pairs. Devices may reduce available resolution at entry. The CPU decoder writes 32-row strips into the transferable output buffer. Uploads use at most 16 MiB per XR frame for the first photo and 8 MiB for later photos. The two slots alternate between display and upload. A single-photo album only needs one slot.
- Exit VR, system session end or context loss releases the session resources. The application keeps the selected file descriptors and header metadata to support re-entry. Normal browsing reuses the large allocations. Short-lived JS objects, UI drawing, browser streams, ZIP codecs and the XR runtime still manage their own memory. A photo that cannot fit the reserved arena reports an error without expanding the workspace.
- A 48 MP pair needs 192 MB for one RGBA8 copy. Decoder memory, a transferable output buffer, GPU storage, mipmaps and XR swapchains can overlap. The decoder has a 512 MiB WASM ceiling per instance and a 128 MiB filtered-row limit. Very large progressive images may also need full coefficient storage. Memory or device limits can force a reduction or prevent a decode. An in-view notice explains fallback. Browser logs show original, requested decode, upload and per-eye layer dimensions without names.
- There is no app-level 100-photo cap. A headset picker can still limit selections. Compare the received count with your selection, append more batches, or use a ZIP.

## Develop and test

The runtime is checked into `public/stereo-webxr/`. Use a current Node.js version (tested with 26.15.1), npm and an installed Chrome for browser tests.

```sh
npm ci
npm test
npm run dev -- --ip 127.0.0.1 --port 8791
```

Open [the local directory](http://127.0.0.1:8791/stereo-webxr). A non-XR browser can test selection and will explain why Enter VR is disabled. In a second shell run the checks below. The optional large tests use Python 3 with Pillow and can consume substantial RAM.

```sh
npm run test:browser
STRESS=500 npm run test:browser
python3 tests/quest-fixture.py
QUEST_ALBUM=1 npm run test:browser
python3 tests/large.py
node tests/large.js
node tests/benchmark.js
# Optional 150-entry startup benchmarks. Requires quest.zip and about 1.5 GB of disk.
python3 tests/startup-fixture.py
node tests/startup.js
node tests/live.js
VIEWER_URL=https://titusng.net/stereo-webxr npm run test:browser
```

The browser tests use Playwright with isolated Chrome, real WebGL 2 and simulated XR frame inputs. They write screenshots and an eye chart into ignored `test-results/`. See the [test report](TESTING.md) and [headset chart](tests/eye-chart.jpg).

### Rebuild the vendored files

- `npm run vendor` copies the native ES module, local worker and BSD license from the pinned @zip.js/zip.js 2.31.1 dependency. Deflate uses the browser compression streams API.
- `npm run build:worker` bundles the standalone decoder worker and its imports with esbuild. Run it after changing worker code, jpeg-core.js or shared geometry. The pretest check ensures the checked-in source matches.
- `npm run build:jpeg` uses Zig 0.14.1 on PATH, curl, shasum and tar. It downloads and checksum-verifies IJG 9f, compiles the decoder and [scanline code](scripts/jpeg.c) for wasm32-wasi with SIMD, and includes the IJG README. This software is based in part on the work of the Independent JPEG Group.
- `npm run build:inputs` downloads four checksum-pinned [WebXR Input Profiles assets](https://github.com/immersive-web/webxr-input-profiles/tree/f4992299601614adbfefd398dc8e281556bb7444/packages/assets) and the MIT license. It interleaves geometry, preserves the hand inverse binds and controller rigs, and downsamples the two controller textures to 512 × 512. The result is served locally in `vendor/inputs.bin`. No Three.js or runtime glTF loader is used. The original assets and trademarks belong to their respective owners.
- Ordinary development, deployment and viewing require no decoder rebuild. Test fixtures, scripts, source archives, photos and secrets stay outside the static root.

## Publish

The assets-only [Wrangler config](wrangler.jsonc) serves the exact HTTPS path and its slash-delimited subtree. Keep the public root one level above the viewer. Use the [slash URL](https://titusng.net/stereo-webxr/) for links with queries. Do not widen the routes to similarly named siblings.

With a Wrangler login for the intended account, check the zone, existing deployments and routes before releasing. Confirm the homepage and unrelated paths still behave as before.

```sh
npx wrangler whoami
npx wrangler deploy --dry-run
npx wrangler deploy
node tests/live.js
```

When only the Cloudflare CLI is authenticated, use an isolated staging directory. This keeps the project's Wrangler config intact. The first release used cf 1.4.0 and Wrangler 4.177.0. Review the generated Worker config, asset list and both route patterns before publishing the prebuilt output.

```sh
stage=$(mktemp -d)
cp wrangler.jsonc "$stage/"
rsync -ar --exclude=.DS_Store public/ "$stage/public/"
cd "$stage"
printf '%s\n' '{"name":"viewer-release","private":true,"type":"module"}' > package.json
cf migrate --force
cf deploy --dry-run
cat .cloudflare/output/v1/workers/default/worker.config.json
find .cloudflare/output/v1/workers/default/assets -type f
cf workers triggers deploy --dry-run --prebuilt
cf deploy --prebuilt
cf workers deployments list --worker titusng-stereo-webxr
```

The original apex had no address or origin. The release added a proxied AAAA record pointing at `100::`, a [Cloudflare originless placeholder](https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/). Only the two viewer routes have content from this Worker. A future homepage needs its own routing or a real origin. Preserve the existing subdomain and avoid creating a catch-all for this viewer.
