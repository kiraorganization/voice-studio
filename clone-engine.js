'use strict';

/* استنساخ الصوت — نسخة تجريبية
   التوليد على VoxCPM2 من Hugging Face بطريقة Ultimate Cloning (المرجع + نصه، cfg 2.0) */

const $ = (s, r = document) => r.querySelector(s);
const LS_HF = 'vs_hf_token';
const LS_KEY = 'vs_key';                 // مفتاح Gemini المشترك مع الموقع الأصلي
const LS_TRIM = 'vs_clone_trim';
const LS_TASH = 'vs_clone_tash';

const PRIMARY = { base: 'https://openbmb-voxcpm-demo.hf.space', kind: 'v2', label: 'VoxCPM2 (openbmb)' };
const FALLBACK = { base: 'https://yeyee2609-voxcpm2.hf.space', kind: 'clone', label: 'VoxCPM2 (احتياطي)' };

const MAX_CHARS = 560;      // ~٣٥–٤٠ ثانية كلام
const GAP_SEC = 0.3;        // وقفة بين المقاطع
const TARGET_RMS = 0.11;    // ~ -19 dBFS
const MP3_KBPS = 96;

const SAMPLE = 'النهاردة هنشوف حكاية غريبة حصلت في آخر الشارع. واحد من الجيران، راجل هادي مبيتكلمش كتير، فتح باب شقته الصبح ولقى قدامه صندوق خشب قديم مكتوب عليه اسمه. الصندوق كان مقفول بمفتاح صغير، والمفتاح كان جوّاه.';

const state = {
  refBlob: null, refName: 'ref', rec: null, recChunks: [],
  refDur: 0, uploaded: {},            // uploaded[base] = gradio path
  audioUrl: null, mp3Blob: null, ctrl: null, busy: false
};

/* ---------- helpers ---------- */
function setStatus(msg, kind) {
  const el = $('#status');
  el.textContent = msg || '';
  el.className = 'status ' + (kind || '');
}
function log(msg, kind) {
  const el = $('#log');
  const line = document.createElement('div');
  if (kind) line.className = kind;
  line.textContent = msg;
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fmt = (s) => {
  s = Math.max(0, Math.round(s));
  const m = Math.floor(s / 60);
  return m + ':' + String(s % 60).padStart(2, '0');
};
const token = () => (localStorage.getItem(LS_HF) || '').trim();
function authH(t) {
  const h = {};
  if (t) h['Authorization'] = 'Bearer ' + t;
  return h;
}

/* ---------- تقسيم النص ---------- */
function splitSentences(t) {
  const out = [];
  let buf = '';
  const ends = '.!?؟…۔';
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    buf += c;
    if (ends.indexOf(c) >= 0 || c === '\n') {
      const s = buf.trim();
      if (s) out.push(s);
      buf = '';
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

function chunkText(text, max) {
  max = max || MAX_CHARS;
  const sents = splitSentences(text.replace(/\r/g, ''));
  const chunks = [];
  let cur = '';
  const push = (s) => { s = s.trim(); if (s) chunks.push(s); };
  for (let s of sents) {
    while (s.length > max) {
      if (cur) { push(cur); cur = ''; }
      const slice = s.slice(0, max);
      let cut = -1;
      ['،', '؛', ':', ',', ' '].forEach(sep => {
        const i = slice.lastIndexOf(sep);
        if (i > cut) cut = i;
      });
      if (cut < max * 0.45) cut = max - 1;
      push(s.slice(0, cut + 1));
      s = s.slice(cut + 1).trim();
    }
    if (!cur) cur = s;
    else if ((cur + ' ' + s).length <= max) cur += ' ' + s;
    else { push(cur); cur = s; }
  }
  push(cur);
  return chunks;
}

const estSeconds = (chars) => chars / 14.5;

/* ---------- صوت: فك، قص صمت، WAV ---------- */
let actx = null;
function ac() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  return actx;
}

async function decodeBlob(blob) {
  const ab = await blob.arrayBuffer();
  return await new Promise((res, rej) => {
    const p = ac().decodeAudioData(ab, res, rej);
    if (p && p.then) p.then(res, rej);
  });
}

function trimSilence(data, rate) {
  const th = 0.012;
  let a = 0, b = data.length - 1;
  while (a < data.length && Math.abs(data[a]) < th) a++;
  while (b > a && Math.abs(data[b]) < th) b--;
  if (b <= a) return data;
  const pad = Math.round(0.08 * rate);
  a = Math.max(0, a - pad); b = Math.min(data.length - 1, b + pad);
  return data.slice(a, b + 1);
}

function wav16(float32, rate) {
  const len = float32.length;
  const buf = new ArrayBuffer(44 + len * 2);
  const dv = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + len * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, len * 2, true);
  let o = 44;
  for (let i = 0; i < len; i++) {
    let s = Math.max(-1, Math.min(1, float32[i]));
    dv.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

/* يحوّل أي مقطع لمونو 24k WAV جاهز للرفع */
async function toRefWav(blob, doTrim) {
  const buf = await decodeBlob(blob);
  const rate = 24000;
  let mono = buf.getChannelData(0);
  if (buf.numberOfChannels > 1) {
    const b = buf.getChannelData(1);
    const m = new Float32Array(mono.length);
    for (let i = 0; i < mono.length; i++) m[i] = (mono[i] + b[i]) / 2;
    mono = m;
  }
  if (doTrim) mono = trimSilence(mono, buf.sampleRate);
  const off = new OfflineAudioContext(1, Math.ceil(mono.length * rate / buf.sampleRate), rate);
  const src = off.createBufferSource();
  const tmp = off.createBuffer(1, mono.length, buf.sampleRate);
  tmp.getChannelData(0).set(mono);
  src.buffer = tmp;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return wav16(rendered.getChannelData(0), rate);
}

/* ---------- VoxCPM API ---------- */
async function uploadRef(space, wavBlob, t) {
  if (state.uploaded[space.base]) return state.uploaded[space.base];
  const fd = new FormData();
  fd.append('files', wavBlob, 'reference.wav');
  const r = await fetch(space.base + '/gradio_api/upload?upload_id=' + Math.random().toString(36).slice(2), {
    method: 'POST', body: fd, headers: authH(t)
  });
  if (!r.ok) throw new Error('فشل رفع المقطع (' + r.status + ')');
  const j = await r.json();
  const path = Array.isArray(j) ? j[0] : (j && j[0]);
  if (!path) throw new Error('فشل رفع المقطع');
  state.uploaded[space.base] = path;
  return path;
}

function apiError(detail) {
  let msg = '';
  try {
    const j = typeof detail === 'string' ? JSON.parse(detail) : detail;
    msg = (j && (j.error || j.detail || j.message)) || '';
  } catch (e) { msg = String(detail || ''); }
  const err = new Error(msg || 'خطأ من السيرفر');
  if (/ZeroGPU quota/i.test(msg)) { err.code = 'quota'; }
  return err;
}

async function callSpace(space, data, t, onTick) {
  const api = space.kind === 'v2' ? '/generate' : '/generate_clone';
  const url = space.base + '/gradio_api/call' + api;
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, authH(t)),
      body: JSON.stringify({ data: data }),
      signal: state.ctrl.signal
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    const err = new Error('مش قادر أوصل للسيرفر'); err.code = 'net'; throw err;
  }
  if (r.status === 503) {
    const err = new Error('السيرفر مزدحم'); err.code = 'queue'; throw err;
  }
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    if (r.status === 401 && t) { const err = new Error('التوكن مرفوض'); err.code = 'token'; throw err; }
    const err = apiError(body); err.status = r.status; throw err;
  }
  const { event_id } = await r.json();
  if (!event_id) throw new Error('مفيش رد من السيرفر');

  const s = await fetch(url + '/' + event_id, { headers: authH(t), signal: state.ctrl.signal });
  if (!s.ok || !s.body) throw apiError(await s.text().catch(() => ''));

  const reader = s.body.getReader();
  const dec = new TextDecoder();
  let rest = '', ev = null, result = null, errOut = null, lastTick = Date.now();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    rest += dec.decode(value, { stream: true });
    let i;
    while ((i = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, i).trim();
      rest = rest.slice(i + 1);
      if (!line) continue;
      if (line.indexOf('event:') === 0) { ev = line.slice(6).trim(); continue; }
      if (line.indexOf('data:') !== 0) continue;
      const d = line.slice(5).trim();
      if (ev === 'complete') { try { result = JSON.parse(d); } catch (e) { errOut = new Error('رد غير مفهوم'); } }
      else if (ev === 'error') { errOut = apiError(d); }
      else if (ev === 'generating' || ev === 'process_generating') { if (onTick) onTick('gen'); }
    }
    if (Date.now() - lastTick > 4000) { lastTick = Date.now(); if (onTick) onTick('wait'); }
  }
  if (errOut) throw errOut;
  if (!result) throw new Error('مفيش صوت رجع');
  const item = Array.isArray(result) ? result[0] : result;
  let fileUrl = item && (item.url || item.path || item);
  if (typeof fileUrl !== 'string') throw new Error('رد غير مفهوم');
  if (fileUrl.charAt(0) === '/') fileUrl = space.base + fileUrl;
  return fileUrl;
}

async function fetchBlob(url, t) {
  const r = await fetch(url, { headers: authH(t), signal: state.ctrl.signal });
  if (!r.ok) throw new Error('فشل تحميل الصوت (' + r.status + ')');
  return await r.blob();
}

/* ---------- التوليد ---------- */
async function generateChunk(space, text, refPath, refText, t, tag) {
  const refData = { path: refPath, meta: { _type: 'gradio.FileData' } };
  const data = space.kind === 'v2'
    ? [text, '', refData, true, refText, 2.0, false, false]
    : [refData, refText, text];
  let lastErr = null;
  const maxTries = space === PRIMARY ? 6 : 2;
  for (let attempt = 0; attempt < maxTries; attempt++) {
    try {
      const url = await callSpace(space, data, t, (phase) => {
        $('#prog-label').textContent = phase === 'gen' ? tag + ' · بيتولّد' : tag + ' · مستني السيرفر';
      });
      return await fetchBlob(url, t);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      lastErr = e;
      if (e.code === 'queue') {
        const wait = 4 + attempt * 3;
        log('  السيرفر مزدحم — محاولة ' + (attempt + 1) + '/' + maxTries + ' بعد ' + wait + ' ثانية', 'warn');
        $('#prog-label').textContent = tag + ' · في الطابور';
        await sleep(wait * 1000);
        continue;
      }
      break;
    }
  }
  throw lastErr || new Error('فشل التوليد');
}

/* ---------- التجميع ---------- */
async function assemble(buffers) {
  const sr = buffers[0].sampleRate;
  const gap = Math.round(GAP_SEC * sr);
  let total = gap * (buffers.length - 1);
  buffers.forEach(b => { total += b.length; });
  const out = new Float32Array(total);
  let off = 0;
  const gains = [];
  for (const b of buffers) {
    const ch = b.getChannelData(0);
    let sum = 0, peak = 0;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      sum += v * v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sum / Math.max(1, ch.length));
    let g = rms > 0.0005 ? TARGET_RMS / rms : 1;
    if (peak * g > 0.97) g = 0.97 / Math.max(peak, 0.0001);
    g = Math.max(0.2, Math.min(4, g));
    gains.push(+g.toFixed(2));
    for (let i = 0; i < ch.length; i++) out[off + i] = ch[i] * g;
    off += ch.length + gap;
  }
  for (let i = 0; i < out.length; i++) {
    if (out[i] > 0.985) out[i] = 0.985;
    else if (out[i] < -0.985) out[i] = -0.985;
  }
  return { pcm: out, sampleRate: sr, gains: gains };
}

function encodeMp3(pcm, sr, kbps) {
  if (typeof lamejs === 'undefined') return null;
  const enc = new lamejs.Mp3Encoder(1, sr, kbps || MP3_KBPS);
  const block = 1152;
  const data = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const s = pcm[i];
    data[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const parts = [];
  for (let i = 0; i < data.length; i += block) {
    const buf = enc.encodeBuffer(data.subarray(i, Math.min(i + block, data.length)));
    if (buf.length) parts.push(new Uint8Array(buf));
  }
  const end = enc.flush();
  if (end.length) parts.push(new Uint8Array(end));
  return new Blob(parts, { type: 'audio/mpeg' });
}

/* ---------- التشكيل ---------- */
async function tashkeelText(text) {
  const k = localStorage.getItem(LS_KEY) || '';
  if (!k) throw new Error('مفيش مفتاح Gemini محفوظ — افتح الإعداد في الموقع الأصلي وحطه.');
  const paras = text.split(/\n{2,}/).filter(p => p.trim());
  const out = [];
  for (const p of paras) {
    const chunks = p.length > 1600 ? chunkText(p, 1600) : [p];
    const done = [];
    for (const c of chunks) {
      done.push(await geminiTashkeel(c, k));
    }
    out.push(done.join(' '));
  }
  return out.join('\n\n');
}

async function geminiTashkeel(text, k) {
  const prompt = 'أضف التشكيل الكامل (الفتحة والضمة والكسرة والسكون والشدة والتنوين) للنص العربي التالي. '
    + 'ممنوع تغيّر أي كلمة أو حرف أو تضيف أو تحذف أي شيء. رجّع النص المشكَّل بس من غير أي شرح:\n\n' + text;
  const models = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest'];
  let lastErr = null;
  for (const m of models) {
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + m + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0 } })
      });
      const j = await r.json().catch(() => null);
      if (r.status === 404) continue;
      if (!r.ok) { lastErr = new Error((j && j.error && j.error.message) || ('HTTP ' + r.status)); continue; }
      const parts = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
      const t = parts && parts.map(x => x.text || '').join('').trim();
      if (t) return t;
      lastErr = new Error('رد فاضي');
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('فشل التشكيل');
}

/* ---------- الواجهة ---------- */
function refreshTokenUI() {
  const on = !!token();
  const chip = $('#btn-token-state');
  chip.textContent = on ? 'التوكن مضاف' : 'التوكن غير مضاف';
  chip.classList.toggle('on', on);
  $('#token-input').value = on ? '••••••••••••' : '';
}

function setRef(blob, name, dur) {
  state.refBlob = blob;
  state.refName = name || 'ref';
  state.refDur = dur || 0;
  state.uploaded = {};
  const a = $('#ref-audio');
  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  state.audioUrl = URL.createObjectURL(blob);
  a.src = state.audioUrl;
  a.classList.remove('hidden');
  $('#ref-play').classList.remove('hidden');
  $('#ref-state').textContent = 'المقطع جاهز: ' + (dur ? dur.toFixed(1) + ' ثانية' : 'تم') + ' — ' + (name || '');
  $('#ref-state').className = 'hint mt8 ok';
}

async function fileToRef(file) {
  try {
    setStatus('بجهّز المقطع…');
    const buf = await decodeBlob(file);
    setRef(file, file.name, buf.duration);
    if (buf.duration < 5) setStatus('المقطع قصير (أقل من ٥ ثواني) — الجودة ممكن تكون ضعيفة.', 'warn');
    else if (buf.duration > 25) setStatus('المقطع طويل — الأفضل ١٠–١٥ ثانية.', 'warn');
    else setStatus('');
  } catch (e) {
    setStatus('مش قادر أقرا الملف ده. جرّب mp3 أو wav.', 'err');
  }
}

function updateCounts() {
  const t = $('#txt').value.trim();
  const chunks = t ? chunkText(t) : [];
  $('#count').textContent = t.length + ' حرف · ' + chunks.length + ' مقطع · حوالي ' + fmt(chunks.reduce((a, c) => a + estSeconds(c.length), 0));
  $('#ref-count').textContent = $('#ref-text').value.trim().length + ' حرف';
}

async function startRecording() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const rec = new MediaRecorder(stream);
    state.rec = rec;
    state.recChunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) state.recChunks.push(e.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(state.recChunks, { type: state.recChunks[0] ? state.recChunks[0].type : 'audio/webm' });
      $('#ref-rec').classList.remove('hidden');
      $('#ref-stop').classList.add('hidden');
      await fileToRef(new File([blob], 'recording.webm', { type: blob.type }));
    };
    rec.start();
    $('#ref-rec').classList.add('hidden');
    $('#ref-stop').classList.remove('hidden');
    setStatus('بسجّل… اتكلم ١٠–١٥ ثانية وبعدين اضغط إيقاف.');
  } catch (e) {
    setStatus('مش قادر أفتح الميكروفون. ارفع ملف بدل التسجيل.', 'err');
  }
}

function stopRecording() {
  if (state.rec && state.rec.state !== 'inactive') state.rec.stop();
}

async function run() {
  if (state.busy) return;
  const text = $('#txt').value.trim();
  const refText = $('#ref-text').value.trim();
  if (!state.refBlob) { setStatus('ارفع أو سجّل المقطع المرجعي الأول.', 'err'); return; }
  if (!refText) { setStatus('اكتب نص المقطع المرجعي بالحرف — لازم لتقنية الاستنساخ.', 'err'); return; }
  if (!text) { setStatus('اكتب النص اللي عايز تحوّله لصوت.', 'err'); return; }

  state.busy = true;
  state.ctrl = new AbortController();
  $('#btn-go').disabled = true;
  $('#btn-cancel').classList.remove('hidden');
  $('#prog-card').classList.remove('hidden');
  $('#player-card').classList.add('hidden');
  $('#log').innerHTML = '';
  $('#prog-fill').style.width = '0%';
  setStatus('');

  const t0 = Date.now();
  const tick = setInterval(() => { $('#prog-time').textContent = fmt((Date.now() - t0) / 1000); }, 500);
  const tk = token();

  try {
    let body = text;
    if ($('#tashkeel').checked) {
      setStatus('بشكّل النص…');
      log('تشكيل النص قبل التوليد…');
      body = await tashkeelText(text);
      log('تم التشكيل', 'ok');
    }

    let chunks = chunkText(body);
    log('النص اتقسم لـ ' + chunks.length + ' مقطع (أقصى ' + MAX_CHARS + ' حرف لكل مقطع)');

    setStatus('بجهّز المقطع المرجعي…');
    const wav = await toRefWav(state.refBlob, $('#trim-ref').checked);
    log('المقطع المرجعي جاهز (' + Math.round(wav.size / 1024) + ' كيلوبايت)');

    const buffers = [];
    for (let i = 0; i < chunks.length; i++) {
      const tag = 'مقطع ' + (i + 1) + '/' + chunks.length;
      $('#prog-label').textContent = tag;
      log(tag + ' (' + chunks[i].length + ' حرف، ~' + Math.round(estSeconds(chunks[i].length)) + ' ثانية)…');
      let blob = null, lastErr = null;
      for (const space of [PRIMARY, FALLBACK]) {
        try {
          if (space === FALLBACK && i === 0) log('بحاول على السيرفر الاحتياطي…', 'warn');
          const refPath = await uploadRef(space, wav, tk);
          blob = await generateChunk(space, chunks[i], refPath, refText, tk, tag);
          if (blob && blob.size > 1000) { log('  ✓ ' + space.label, 'ok'); break; }
          blob = null;
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          lastErr = e;
          log('  ✗ ' + space.label + ': ' + (e.message || 'خطأ'), 'warn');
        }
      }
      if (!blob) throw lastErr || new Error('مقدرتش أولّد المقطع ' + (i + 1));
      const buf = await decodeBlob(blob);
      if (buf.duration < 0.2) throw new Error('المقطع رجع فاضي');
      buffers.push(buf);
      if (i === 0 && chunks.length > 1) {
        const secPerChar = buf.duration / Math.max(1, chunks[0].length);
        if (secPerChar * MAX_CHARS > 42) {
          const newMax = Math.max(180, Math.floor(40 / secPerChar));
          const rest = chunks.slice(1).join(' ');
          chunks = [chunks[0]].concat(chunkText(rest, newMax));
          log('الصوت أبطأ من المتوقع — باقي النص اتقسم لمقاطع أصغر (' + newMax + ' حرف) لتجنّب قطع الكلام', 'warn');
        }
      }
      $('#prog-fill').style.width = Math.round(((i + 1) / chunks.length) * 100) + '%';
    }

    $('#prog-label').textContent = 'بجمّع الملف';
    setStatus('بجمّع المقاطع…');
    const res = await assemble(buffers);
    log('التجميع تم — ' + fmt(res.pcm.length / res.sampleRate) + ' دقايق، معايرة: ' + res.gains.join(', '));

    const mp3 = encodeMp3(res.pcm, res.sampleRate, MP3_KBPS);
    const outBlob = mp3 || wav16(res.pcm, res.sampleRate);
    state.mp3Blob = outBlob;

    const url = URL.createObjectURL(outBlob);
    const player = $('#player');
    if (player.src) URL.revokeObjectURL(player.src);
    player.src = url;
    $('#btn-download').href = url;
    $('#btn-download').download = 'voice-clone-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + (mp3 ? '.mp3' : '.wav');
    $('#player-meta').textContent = fmt(res.pcm.length / res.sampleRate) + ' · ' + (mp3 ? 'MP3 ' + MP3_KBPS + 'k' : 'WAV') + ' · ' + Math.round(outBlob.size / 1024) + ' كيلوبايت';
    $('#player-card').classList.remove('hidden');
    $('#prog-fill').style.width = '100%';
    $('#prog-label').textContent = 'تم';
    setStatus('الصوت جاهز ✓', 'ok');
    log('تم في ' + fmt((Date.now() - t0) / 1000), 'ok');
    $('#player-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) {
    if (e.name === 'AbortError') {
      setStatus('اتلغى.', 'warn');
      log('اتلغى بواسطة المستخدم', 'warn');
    } else {
      let msg = e.message || 'خطأ غير معروف';
      if (e.code === 'quota') msg = 'خلصت حصة السيرفر المجاني. حط توكن Hugging Face في الإعداد وحاول تاني.';
      setStatus(msg, 'err');
      log(msg, 'err');
    }
  } finally {
    clearInterval(tick);
    state.busy = false;
    $('#btn-go').disabled = false;
    $('#btn-cancel').classList.add('hidden');
  }
}

/* ---------- ربط الأحداث ---------- */
function init() {
  refreshTokenUI();
  updateCounts();

  $('#ref-file').onchange = (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) fileToRef(f);
  };
  $('#ref-rec').onclick = startRecording;
  $('#ref-stop').onclick = stopRecording;
  $('#ref-play').onclick = () => { const a = $('#ref-audio'); a.currentTime = 0; a.play(); };
  $('#ref-text').oninput = updateCounts;
  $('#txt').oninput = updateCounts;
  $('#btn-sample').onclick = () => { $('#txt').value = SAMPLE; updateCounts(); };
  $('#btn-go').onclick = run;
  $('#btn-cancel').onclick = () => { if (state.ctrl) state.ctrl.abort(); };

  $('#trim-ref').checked = localStorage.getItem(LS_TRIM) !== '0';
  $('#trim-ref').onchange = () => localStorage.setItem(LS_TRIM, $('#trim-ref').checked ? '1' : '0');
  $('#tashkeel').checked = localStorage.getItem(LS_TASH) === '1';
  $('#tashkeel').onchange = () => localStorage.setItem(LS_TASH, $('#tashkeel').checked ? '1' : '0');

  $('#btn-save-token').onclick = () => {
    const v = $('#token-input').value.trim();
    if (!v || v.indexOf('•') === 0) { $('#token-status').textContent = 'اكتب التوكن الأول.'; return; }
    localStorage.setItem(LS_HF, v);
    refreshTokenUI();
    $('#token-status').textContent = 'اتحفظ على جهازك ✓';
    $('#token-status').className = 'status ok';
  };
  $('#btn-del-token').onclick = () => {
    localStorage.removeItem(LS_HF);
    refreshTokenUI();
    $('#token-status').textContent = 'اتمسح.';
    $('#token-status').className = 'status';
  };
  $('#btn-test-token').onclick = async () => {
    const v = token();
    $('#token-status').textContent = 'بختبر…';
    $('#token-status').className = 'status';
    try {
      const r = await fetch('https://huggingface.co/api/whoami-v2', { headers: authH(v) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      $('#token-status').textContent = 'التوكن شغال ✓ (' + (j.name || j.fullname || 'حساب') + ')';
      $('#token-status').className = 'status ok';
    } catch (e) {
      $('#token-status').textContent = 'التوكن مش شغال: ' + (e.message || '');
      $('#token-status').className = 'status err';
    }
  };
}

document.addEventListener('DOMContentLoaded', init);
