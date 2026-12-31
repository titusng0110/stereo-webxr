import { Album } from './album.js';
import { albumPlans, compile, inspectAlbum, textureLimits } from './decode.js';
import { preloadModels } from './inputs.js';
import { run } from './xr.js';

const get = id => document.getElementById(id);
const media = get('media'), enter = get('enter'), support = get('support'), result = get('result');
const filter = media.accept;
const album = new Album();
const canvas = document.createElement('canvas');
let cursor = 0, gl, busy = false, ready = false;
const lifetime = new AbortController();
let headers = Promise.resolve();
// Start all static work at page load. Keep file selection usable during it.
const assets = Promise.allSettled([compile(),preloadModels()]);
const plural = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

function update() {
  get('add').disabled = get('all').disabled = get('lowMemory').disabled = busy;
  get('count').value = plural(album.items.length, 'photo');
  enter.disabled = busy || !ready || !album.items.length;
}
function scanSelection(added) {
  const end=album.items.length;
  const batch=album.items.slice(-added);
  const status=get('dimensions');
  status.hidden=false;
  status.textContent='Checking photo dimensions…';
  headers=headers.then(async()=>{
    await inspectAlbum(batch,lifetime.signal,(checked,total)=>{
      if (end===album.items.length && checked%20===0)
        status.textContent='Checking photo dimensions · '+checked+' / '+total;
    });
    if (end!==album.items.length || lifetime.signal.aborted) return;
    const limits=gl && !gl.isContextLost() ? textureLimits(gl) : [65536,65536];
    return albumPlans(album.items,limits);
  }).catch(error=>{
    if (!lifetime.signal.aborted) console.warn('Header preview failed',error.message);
  }).finally(()=>{
    if (end===album.items.length) status.hidden=true;
  });
}
function report(detail) {
  const details = document.querySelector('details');
  const warnings = details.querySelector('ul');
  // Keep repeated visits to a broken photo from growing the DOM forever.
  if (warnings.lastElementChild?.textContent === detail) return;
  if (warnings.childElementCount >= 50) warnings.firstElementChild.remove();
  const li = document.createElement('li');
  li.textContent = detail;
  warnings.append(li);
  details.querySelector('summary').textContent = plural(warnings.childElementCount, 'recent file warning');
  details.hidden = false;
}
for (const id of ['add','all']) get(id).onclick = () => {
  media.accept = id === 'all' ? '' : filter;
  media.click();
};
media.onchange = async () => {
  const files = Array.from(media.files);
  media.value = '';
  if (!files.length || busy) return;
  busy = true;
  update();
  try {
    const stats = await album.add(files, (i, n) => {
      result.textContent = 'Received ' + plural(n,'file') + ' · Indexing ' + i + ' of ' + n + '…';
    });
    const { received, added, archives, loose, errors } = stats;
    const groups = [archives && plural(archives,'ZIP'), loose && plural(loose,'loose file')].filter(Boolean);
    result.textContent = 'Received ' + plural(received,'file') + ' · Added ' + plural(added,'photo') +
      (groups.length ? ' from ' + groups.join(' and ') : '') + ' · ' + album.items.length + ' total';
    errors.forEach(report);
    // Work ahead while the user prepares to enter. Entry joins this same
    // promise, without losing the click gesture required by requestSession.
    if (added) scanSelection(added);
  } catch (error) { result.textContent = error.message; }
  finally { busy = false; update(); }
};

async function prepare() {
  ready = false;
  update();
  try {
    if (!isSecureContext) throw Error('Open this page over HTTPS to enter VR.');
    if (!navigator.xr || !await navigator.xr.isSessionSupported('immersive-vr'))
      throw Error('VR unavailable here. Open this page in Quest Browser on your headset.');
    gl = canvas.getContext('webgl2', { xrCompatible: true, alpha: true, antialias: false });
    if (!gl) throw Error('WebGL 2 is required.');
    await gl.makeXRCompatible();
    support.textContent = 'Preparing the viewer…';
    const [decoder,models] = await assets;
    if (decoder.status === 'rejected') throw Error('Could not load the JPEG decoder. Reload this page to retry.');
    ready = true;
    support.textContent = models.status === 'rejected'
      ? '3D models unavailable. You can still use the pointer.'
      : 'Ready for VR. Reload to clear your album.';
  } catch (error) { support.textContent = error.message; }
  update();
}
enter.onclick = async () => {
  if (enter.disabled) return;
  busy = true;
  update();
  const timing = { started:performance.now(), headers };
  get('timing').hidden = true;
  try {
    const session = await navigator.xr.requestSession('immersive-vr', {
      requiredFeatures: ['layers'], optionalFeatures: ['local-floor', 'hand-tracking'],
    });
    timing.session=performance.now();
    support.textContent = 'In VR · Look below the photo to browse, or right for distance and exit.';
    await run(session, gl, album.items, cursor, (index, reason) => {
      cursor = index;
      busy = false;
      support.textContent = reason || 'Album saved until you reload this page.';
      if (timing.shown) {
        const ms=(end,start)=>Math.round(end-start)+' ms';
        get('timing').hidden=false;
        get('timing').querySelector('summary').textContent='First photo · '+ms(timing.shown,timing.started);
        get('timing').querySelector('p').textContent=[
          'Quest session '+ms(timing.session,timing.started),
          'Remaining header checks '+ms(timing.scanned,timing.inspectStart),
          'XR and decoder setup '+ms(timing.ready,timing.session+timing.scanned-timing.inspectStart),
          'Local file read '+ms(timing.read,timing.ready),
          'Checksum and JPEG decode '+ms(timing.decoded,timing.read),
          'Upload and first draw '+ms(timing.shown,timing.decoded),
        ].join(' · ');
      }
      update();
    }, report, get('lowMemory').checked, timing);
  } catch (error) {
    busy = false;
    support.textContent = 'Could not enter VR. Check permissions and WebXR Layers support. ' + error.message;
    update();
  }
};
canvas.addEventListener('webglcontextlost', event => {
  event.preventDefault();
  ready = false;
  support.textContent = 'Waiting for graphics recovery…';
  update();
});
canvas.addEventListener('webglcontextrestored', prepare);
window.addEventListener('pagehide', event => {
  if (!event.persisted) { lifetime.abort(); album.dispose(); }
});
prepare();
