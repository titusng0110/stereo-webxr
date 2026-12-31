import { Album } from './album.js';
import { run } from './xr.js';

const get = id => document.getElementById(id);
const media = get('media'), enter = get('enter'), support = get('support'), result = get('result');
const filter = media.accept;
const album = new Album();
const canvas = document.createElement('canvas');
let cursor = 0, gl, busy = false, ready = false;
const plural = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

function update() {
  get('add').disabled = get('all').disabled = get('lowMemory').disabled = busy;
  get('count').value = plural(album.items.length, 'photo');
  enter.disabled = busy || !ready || !album.items.length;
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
    ready = true;
    support.textContent = 'Add photos before entering VR. Reload to clear your album.';
  } catch (error) { support.textContent = error.message; }
  update();
}
enter.onclick = async () => {
  if (enter.disabled) return;
  busy = true;
  update();
  try {
    const session = await navigator.xr.requestSession('immersive-vr', {
      requiredFeatures: ['layers'], optionalFeatures: ['local-floor', 'hand-tracking'],
    });
    support.textContent = 'In VR · Look 65° right. Point and pinch or use the trigger.';
    await run(session, gl, album.items, cursor, (index, reason) => {
      cursor = index;
      busy = false;
      support.textContent = reason || 'Album saved until you reload this page.';
      update();
    }, report, get('lowMemory').checked);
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
window.addEventListener('pagehide', event => { if (!event.persisted) album.dispose(); });
prepare();
