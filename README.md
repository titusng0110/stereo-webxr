# Stereo

[Open Stereo in Quest Browser](https://titusng.net/stereo-webxr) on Meta Quest 3. The viewer shows a flat, room-anchored stereoscopic photo in immersive VR. It requires HTTPS, WebGL 2, WebXR Layers and Touch Plus controllers.

## View an album

1. Choose **Add SBS photos or ZIPs**. Each JPEG must be an upright, already aligned, full-width side-by-side pair with the left view first. Each half keeps all rows and square pixels. A 6000 × 3000 photo produces two square views.
2. Select any mix of JPEGs and ZIPs. **Browse all file types** helps when the picker hides archives. Add more batches to append them. The count reports eligible entries. JPEG validation happens on demand. Reloading clears the list.
3. For less memory use, check **Lower memory** to limit each eye to 2048 × 2048 while preserving aspect ratio. Leave it unchecked for the original 48 MP packed policy. Choose **Enter VR**, facing where you want the photograph. The screen stays put as you move. Recenter with the Quest system to capture a new anchor.
4. On the right controller, **A** advances and **B** goes back. Both wrap. Aim either controller at **−** or **+** and select to move the screen nearer or farther in 0.2 m steps. Each session starts at 3.8 m and stays within 1–8 m. Select **Exit VR** below the distance buttons to return to the album, or use the Quest menu. Re-entering preserves the album and cursor.

The controls sit at eye level, 50° to the right of your starting direction. They face you and stay anchored in the room. Recentring moves both the photo and panel to the new heading. When the controls fade out, look toward the panel, aim at it or change photos to bring them back. A rotating ring just above the photo center indicates loading. The previous good photo stays visible during decoding and GPU upload.

A bad image leaves the previous good photo visible. The counter tracks your position, including failed entries. Press A or B again to continue. The page keeps up to 50 recent warnings until reload.

All photo processing runs on your device. The server delivers static files only. There are no accounts, uploads, remote albums, analytics or external runtime dependencies. Workers and the decoder are served from the same origin. Filenames appear in local text messages only.

## Files and limits

- Extensions are case-insensitive. ZIPs occupy their picker position and use stable, numeric, case-insensitive ordering by full path. Duplicate names and repeated selections are allowed. Subfolders are included. Nested archives, macOS metadata and non-JPEG entries are skipped.
- Use ordinary single-volume ZIP or ZIP64 with Store or Deflate. Store avoids recompressing JPEGs. Encrypted entries are unsupported. Each loose file and each compressed and expanded entry must be at most 128 MiB. The archive can be larger. The index keeps descriptors and reads only the selected payload, checking bounds, size and CRC.
- Export standard RGB or grayscale JPEGs with even packed width and missing or normalized EXIF orientation. Prefer sRGB. The decoder does not apply custom ICC transforms. The viewer trusts eye order. It cannot detect mono, swapped, half-width, top-bottom or misaligned images.
- The output target is the original packed size through 48,000,000 pixels inclusive. Larger images use an even-width proportional fit. A local WebAssembly build of IJG JPEG reads native scanlines. Horizontal and vertical Lanczos3 passes normalize clipped taps separately per eye, using a ring of filtered rows. Known hardware limits are combined before filtering. A later retry starts again from the JPEG.
- Original sizes through 24,000,000 pixels per eye use independent trilinear mip chains. Larger inputs use bilinear filtering without mipmaps. A failed mip allocation retries bilinear at the same size first. The XR compositor controls final sampling.
- Physical size uses the original per-eye aspect inside a 3.81 × 2.5 m box. Distance only changes the transform. Two source textures feed a dynamic stereo quad. A transparent projection layer draws controls. The active image and one replacement are the only photo resources needed. Navigation cancels stale requests.
- The decoder writes 32-row strips into a single transferable RGBA buffer. A session reuses one worker and WebAssembly instance across successful loads. The decoder rewinds its scratch arena for each image, growing only as needed. A failed decode discards the instance. ZIP extraction streams into reusable JPEG storage. The viewer submits up to 8 MiB of photo pixels per XR frame, then transfers the decoded buffer back to the worker for reuse. Two GPU texture pairs alternate between display and upload. The stereo quad grows when necessary, up to the packed limit. For smaller images, the viewer clears unused space and adjusts the quad dimensions to keep the visible photograph centered at the original physical size. The worker and GPU slots are released on exit. The 0.7 scale factor applies only to the controls projection.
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
node tests/live.js
VIEWER_URL=https://titusng.net/stereo-webxr npm run test:browser
```

The browser tests use Playwright with isolated Chrome, real WebGL 2 and simulated XR frame inputs. They write screenshots and an eye chart into ignored `test-results/`. See the [test report](TESTING.md) and [headset chart](tests/eye-chart.jpg).

### Rebuild the vendored files

- `npm run vendor` copies the native ES module, local worker and BSD license from the pinned @zip.js/zip.js 2.31.1 dependency. Deflate uses the browser compression streams API.
- `npm run build:jpeg` uses Zig 0.14.1 on PATH, curl, shasum and tar. It downloads and checksum-verifies IJG 9f, compiles the decoder and [scanline code](scripts/jpeg.c) for wasm32-wasi, and includes the IJG README. This software is based in part on the work of the Independent JPEG Group.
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
