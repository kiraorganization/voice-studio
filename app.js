'use strict';

const API = 'https://generativelanguage.googleapis.com/v1beta';
const LS_KEY = 'vs_key', LS_CLONE_KEY = 'vs_clone_key', LS_MODEL = 'vs_model', LS_CLONED = 'vs_cloned', LS_VOICE = 'vs_voice', LS_STYLE = 'vs_style';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const key = () => localStorage.getItem(LS_KEY) || '';
const cloneKey = () => localStorage.getItem(LS_CLONE_KEY) || key();
const model = () => localStorage.getItem(LS_MODEL) || 'gemini-3.8-flash-tts';

const VOICES = [
  ['Zephyr', 'مشرق'], ['Puck', 'مرح'], ['Charon', 'إخباري'], ['Kore', 'رصين وواضح'],
  ['Fenrir', 'متحمس'], ['Leda', 'شبابي'], ['Orus', 'رصين'], ['Aoede', 'خفيف'],
  ['Callirrhoe', 'هادئ'], ['Autonoe', 'مشرق'], ['Enceladus', 'نفسي'], ['Iapetus', 'واضح'],
  ['Umbriel', 'هادئ'], ['Algieba', 'ناعم'], ['Despina', 'ناعم'], ['Erinome', 'واضح'],
  ['Algenib', 'أجش'], ['Rasalgethi', 'إخباري'], ['Laomedeia', 'مرح'], ['Achernar', 'ناعم'],
  ['Alnilam', 'رصين'], ['Schedar', 'متوازن'], ['Gacrux', 'ناضج'], ['Pulcherrima', 'جسور'],
  ['Achird', 'ودود'], ['Zubenelgenubi', 'عفوي'], ['Vindemiatrix', 'لطيف'],
  ['Sadachbia', 'حيوي'], ['Sadaltager', 'واسع المعرفة'], ['Sulafat', 'دافئ']
];

const STYLES = [
  ['', 'طبيعي (بدون تعديل)'],
  ['cheerful and friendly', 'ودود ومرح'],
  ['excited and energetic', 'متحمس'],
  ['calm and relaxed', 'هادئ ومطمئن'],
  ['sad and slow', 'حزين وهادئ'],
  ['clear and professional news anchor', 'إخباري احترافي'],
  ['warm storytelling', 'سرد قصصي دافئ'],
  ['whispering', 'هامس'],
  ['serious and authoritative', 'جاد ورسمي']
];

const SAMPLE = 'أهلًا بيك في استوديو الصوت. الموقع ده بيحوّل أي نص لكلام طبيعي بالعربية والإنجليزية، وتقدر كمان تعمل نسخة من صوتك وتحوّل بيها أي كلام. جرّب تكتب جملة وشوف النتيجة.';

const state = { sourceBlob: null, consentBlob: null, rec: null, audioUrl: null };

/* ---------- helpers ---------- */
function setStatus(sel, msg, kind) {
  const el = $(sel);
  if (!el) return;
  el.textContent = msg || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}
function fmtErr(e) {
  if (e && e.status === 429) return 'وصلت لحد الطلبات في الدقيقة (الطبقة المجانية). استنى شوية وجرّب تاني.';
  if (e && (e.status === 400 || e.status === 403) && /api key|API_KEY/i.test(e.message || '')) return 'المفتاح مش صحيح. راجع المفتاح في الإعداد.';
  return (e && e.message) || 'حصل خطأ غير متوقع.';
}
class ApiError extends Error {
  constructor(message, status, raw) { super(message); this.status = status; this.raw = raw; }
}
function b64ToBytes(b64) {
  const bin = atob(b64.replace(/^data:[^,]+,/, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}
function findAudioB64(o, depth) {
  depth = depth || 0;
  if (!o || typeof o !== 'object' || depth > 8) return null;
  if (typeof o.data === 'string' && o.data.length > 200) {
    const t = (o.type || '') + ' ' + (o.mime_type || o.mimeType || '');
    if (/audio/i.test(t) || o.data.startsWith('UklGR')) return o.data;
  }
  const keys = Object.keys(o);
  for (let i = 0; i < keys.length; i++) {
    const v = o[keys[i]];
    if (v && typeof v === 'object') { const f = findAudioB64(v, depth + 1); if (f) return f; }
  }
  return null;
}
function splitText(text, max) {
  const parts = [];
  let cur = '';
  const pieces = text.split(/(?<=[\.\!\?؟\n])\s+/);
  for (const p of pieces) {
    if ((cur + ' ' + p).trim().length > max && cur) { parts.push(cur.trim()); cur = p; }
    else cur = (cur ? cur + ' ' + p : p);
    while (cur.length > max * 1.6) { parts.push(cur.slice(0, max)); cur = cur.slice(max); }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.filter(Boolean);
}

/* ---------- audio ---------- */
function encodeWav(buffer) {
  const ch = buffer.numberOfChannels, sr = buffer.sampleRate, n = buffer.length;
  const bytes = 44 + n * ch * 2;
  const ab = new ArrayBuffer(bytes), dv = new DataView(ab);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, bytes - 8, true); w(8, 'WAVE');
  w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, ch, true); dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * ch * 2, true); dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, n * ch * 2, true);
  let off = 44;
  const chans = [];
  for (let c = 0; c < ch; c++) chans.push(buffer.getChannelData(c));
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      let s = Math.max(-1, Math.min(1, chans[c][i]));
      dv.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return new Uint8Array(ab);
}
async function decodeTo24k(blob) {
  const ab = await blob.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const buf = await ctx.decodeAudioData(ab);
  if (ctx.close) ctx.close();
  const frames = Math.max(1, Math.ceil(buf.duration * 24000));
  const off = new OfflineAudioContext(1, frames, 24000);
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  const rendered = await off.startRendering();
  return encodeWav(rendered);
}
async function concatWav(list) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const bufs = [];
  for (const b of list) bufs.push(await ctx.decodeAudioData(b.buffer.slice(0)));
  if (ctx.close) ctx.close();
  const total = bufs.reduce((a, b) => a + b.length, 0);
  const out = new (window.AudioContext || window.webkitAudioContext)().createBuffer(1, total, 24000);
  let off = 0;
  for (const b of bufs) { out.getChannelData(0).set(b.getChannelData(0), off); off += b.length; }
  return new Blob([encodeWav(out)], { type: 'audio/wav' });
}

/* ---------- API ---------- */

function pcmToWav(pcm, rate) {
  rate = rate || 24000;
  const ab = new ArrayBuffer(44 + pcm.length);
  const dv = new DataView(ab);
  const w = function (o, str) { for (let i = 0; i < str.length; i++) dv.setUint8(o + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length, true); w(8, 'WAVE');
  w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, pcm.length, true);
  new Uint8Array(ab, 44).set(pcm);
  return new Uint8Array(ab);
}

async function synthClassic(text, voice, style) {
  const mdl = 'gemini-2.5-flash-preview-tts';
  const prompt = style ? ('Say ' + style + ': ' + text) : text;
  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
    }
  };
  const r = await fetch(API + '/models/' + mdl + ':generateContent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key() },
    body: JSON.stringify(body)
  });
  const j = await r.json().catch(function () { return null; });
  if (!r.ok) throw new ApiError((j && j.error && j.error.message) || ('HTTP ' + r.status), r.status, j);
  const parts = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
  const p0 = parts && parts[0];
  const inline = p0 && (p0.inlineData || p0.inline_data);
  if (!inline || !inline.data) throw new ApiError('الرد رجع من غير صوت', 0, j);
  const pcm = b64ToBytes(inline.data);
  if (pcm[0] === 0x52 && pcm[1] === 0x49 && pcm[2] === 0x46 && pcm[3] === 0x46) return pcm;
  return pcmToWav(pcm, 24000);
}

async function synth(text, voice, style) {
  const base = {
    model: model(),
    response_format: { type: 'audio', mime_type: 'audio/wav' },
    generation_config: { speech_config: [{ voice: voice }] }
  };
  const structured = Object.assign({}, base, {
    input: [{ type: 'user_input', content: [style
      ? { type: 'text', text: text, annotations: [{ type: 'speech_metadata', style: style }] }
      : { type: 'text', text: text }] }]
  });
  let r = await fetch(API + '/interactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key() },
    body: JSON.stringify(structured)
  });
  let j = await r.json().catch(() => null);
  if (!r.ok && j && j.error && /annotation|user_input|input|content/i.test(j.error.message || '')) {
    const plain = Object.assign({}, base, { input: text });
    r = await fetch(API + '/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key() },
      body: JSON.stringify(plain)
    });
    j = await r.json().catch(() => null);
  }
  if (!r.ok) {
    const msg = (j && j.error && j.error.message) || ('HTTP ' + r.status);
    if (r.status === 404 || r.status === 501 || /model|not found|unsupported|not supported/i.test(msg)) {
      console.warn('interactions failed, falling back to generateContent:', msg);
      return await synthClassic(text, voice, style);
    }
    throw new ApiError(msg, r.status, j);
  }
  const b64 = findAudioB64(j);
  if (!b64) {
    console.warn('no audio in interactions response', j);
    return await synthClassic(text, voice, style);
  }
  return b64ToBytes(b64);
}

async function speak() {
  const text = $('#txt').value.trim();
  if (!text) return setStatus('#status', 'اكتب نص الأول.', 'err');
  if (!key()) { $('#nokey-banner').classList.remove('hidden'); return go('setup'); }
  const voice = $('#voice').value;
  const style = $('#style').value;
  const btn = $('#btn-speak');
  btn.disabled = true;
  $('#player-card').classList.add('hidden');
  try {
    const chunks = splitText(text, 1200);
    const parts = [];
    for (let i = 0; i < chunks.length; i++) {
      setStatus('#status', chunks.length > 1 ? 'جاري التحويل… (' + (i + 1) + '/' + chunks.length + ')' : 'جاري التحويل…', 'work');
      parts.push(await synth(chunks[i], voice, style));
    }
    let blob = parts.length === 1 ? new Blob([parts[0]], { type: 'audio/wav' }) : await concatWav(parts);
    let removedMs = 0;
    if ($('#trim') && $('#trim').checked) {
      try { const tr = await trimSilence(blob); blob = tr.blob; removedMs = tr.removedMs; } catch (e) { console.warn('trim failed', e); }
    }
    if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = URL.createObjectURL(blob);
    const p = $('#player');
    p.src = state.audioUrl;
    $('#btn-download').href = state.audioUrl;
    $('#btn-download').download = 'speech-' + Date.now() + '.wav';
    $('#player-meta').textContent = (blob.size / 1024 / 1024).toFixed(2) + ' ميجا · WAV';
    $('#player-card').classList.remove('hidden');
    p.play().catch(() => {});
    setStatus('#status', 'تم. جاهز للسماع أو التنزيل.' + (removedMs > 400 ? ' (اتشال ' + (removedMs / 1000).toFixed(1) + ' ثانية صمت)' : ''), 'ok');
  } catch (e) {
    console.error(e);
    setStatus('#status', fmtErr(e), 'err');
  } finally {
    btn.disabled = false;
  }
}

async function testKey(k) {
  const r = await fetch(API + '/voices?page_size=1', { headers: { 'x-goog-api-key': k } });
  if (r.ok) return true;
  const j = await r.json().catch(() => null);
  throw new ApiError((j && j.error && j.error.message) || ('HTTP ' + r.status), r.status, j);
}

/* ---------- clone ---------- */
async function createVoice() {
  const name = $('#clone-name').value.trim() || 'صوتي';
  if (!state.sourceBlob) return setStatus('#clone-status', 'سجّل عيّنة الصوت الأول.', 'err');
  if (!state.consentBlob) return setStatus('#clone-status', 'سجّل عبارة الموافقة.', 'err');
  if (!cloneKey()) return go('setup');
  const btn = $('#btn-clone');
  btn.disabled = true;
  try {
    setStatus('#clone-status', 'جاري تجهيز التسجيلات…', 'work');
    const [s, c] = await Promise.all([decodeTo24k(state.sourceBlob), decodeTo24k(state.consentBlob)]);
    const body = {
      store: true,
      voice: {
        type: 'replicated',
        display_name: name,
        replicated: {
          source_audio: { mime_type: 'audio/wav', data: bytesToB64(s) },
          consent_audio: { mime_type: 'audio/wav', data: bytesToB64(c) }
        }
      }
    };
    setStatus('#clone-status', 'جاري إنشاء الصوت…', 'work');
    let r = await fetch(API + '/voices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cloneKey() },
      body: JSON.stringify(body)
    });
    let j = await r.json().catch(() => null);
    if (!r.ok && j && j.error && /model/i.test(j.error.message || '')) {
      delete body.voice.model;
      r = await fetch(API + '/voices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cloneKey() },
        body: JSON.stringify(body)
      });
      j = await r.json().catch(() => null);
    }
    if (!r.ok) {
      const m = (j && j.error && j.error.message) || ('HTTP ' + r.status);
      if (r.status === 403 && /quota tier|replication/i.test(m)) {
        throw new ApiError('نسخ الصوت عند جوجل مش متاح على الطبقة المجانية. لو عندك مشروع مفعّل فيه الفوترة، حط مفتاحه في الإعداد في خانة «مفتاح النسخ» وهيشتغل النسخ من غير ما تدفع على التوليد العادي. سعر الكلام بعد التفعيل بسيط: حوالي ربع سنت لكل ١٠ ثواني صوت.', 403, j);
      }
      throw new ApiError(m, r.status, j);
    }
    const id = j.id || j.name || (j.voice && j.voice.id);
    if (!id) throw new ApiError('الصوت اتعمل بس مفيش معرف رجع', 0, j);
    const list = getCloned();
    list.push({ id: id, name: name, at: Date.now() });
    localStorage.setItem(LS_CLONED, JSON.stringify(list));
    renderCloned(); renderVoices();
    $('#voice').value = id;
    localStorage.setItem(LS_VOICE, id);
    setStatus('#clone-status', 'تم إنشاء الصوت. تقدر تختاره من قائمة الأصوات في تبويب التحويل.', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('#clone-status', fmtErr(e), 'err');
  } finally {
    btn.disabled = false;
  }
}
function getCloned() {
  try { return JSON.parse(localStorage.getItem(LS_CLONED) || '[]'); } catch (e) { return []; }
}
function renderCloned() {
  const wrap = $('#cloned-list');
  const list = getCloned();
  wrap.innerHTML = '';
  if (!list.length) { wrap.innerHTML = '<p class="hint">لسه مفيش أصوات منسوخة.</p>'; return; }
  list.forEach(function (v) {
    const row = document.createElement('div');
    row.className = 'vrow';
    row.innerHTML = '<div><div class="nm"></div><div class="id"></div></div>' +
      '<div class="row gap6"><button class="btn small" data-use="' + v.id + '">استخدم</button>' +
      '<button class="btn small ghost" data-del="' + v.id + '">حذف</button></div>';
    row.querySelector('.nm').textContent = v.name;
    row.querySelector('.id').textContent = v.id;
    wrap.appendChild(row);
  });
  $$('[data-use]', wrap).forEach(function (b) {
    b.onclick = function () {
      $('#voice').value = b.getAttribute('data-use');
      localStorage.setItem(LS_VOICE, b.getAttribute('data-use'));
      go('tts');
    };
  });
  $$('[data-del]', wrap).forEach(function (b) {
    b.onclick = async function () {
      const id = b.getAttribute('data-del');
      if (!confirm('تحذف الصوت ده من حسابك؟')) return;
      try {
        await fetch(API + '/voices/' + encodeURIComponent(id), { method: 'DELETE', headers: { 'x-goog-api-key': cloneKey() } });
      } catch (e) { /* ignore */ }
      localStorage.setItem(LS_CLONED, JSON.stringify(getCloned().filter(function (x) { return x.id !== id; })));
      renderCloned(); renderVoices();
    };
  });
}

/* ---------- recording ---------- */
async function startRec(target) {
  if (state.rec) return;
  const btn = $(target === 'source' ? '#rec-source' : '#rec-consent');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const parts = [];
    const started = Date.now();
    mr.ondataavailable = function (e) { if (e.data && e.data.size) parts.push(e.data); };
    mr.onstop = function () {
      stream.getTracks().forEach(function (t) { t.stop(); });
      const blob = new Blob(parts, { type: parts[0] ? parts[0].type : 'audio/webm' });
      setBlob(target, blob);
      state.rec = null;
      btn.classList.remove('rec');
      btn.textContent = '● سجّل';
      clearInterval(timer);
    };
    mr.start();
    state.rec = { mr: mr, target: target };
    btn.classList.add('rec');
    const timer = setInterval(function () {
      const s = Math.round((Date.now() - started) / 1000);
      btn.textContent = '■ وقّف (' + s + 'ث)';
    }, 300);
    btn.textContent = '■ وقّف (0ث)';
  } catch (e) {
    setStatus(target === 'source' ? '#source-state' : '#consent-state', 'مش قادر أوصل للميكروفون. اسمح للموقع بالميكروفون.', 'err');
  }
}
function stopRec() {
  if (state.rec && state.rec.mr.state !== 'inactive') state.rec.mr.stop();
}
async function setBlob(target, blob) {
  if (target === 'source') { state.sourceBlob = blob; $('#source-audio').src = URL.createObjectURL(blob); $('#source-audio').classList.remove('hidden'); }
  else { state.consentBlob = blob; $('#consent-audio').src = URL.createObjectURL(blob); $('#consent-audio').classList.remove('hidden'); }
  let dur = 0;
  try { dur = await blobDuration(blob); } catch (e) {}
  const txt = 'جاهز · ' + (dur ? Math.round(dur) + ' ثانية · ' : '') + (blob.size / 1024).toFixed(0) + ' كيلو';
  setStatus(target === 'source' ? '#source-state' : '#consent-state', txt, 'ok');
}
function blobDuration(blob) {
  return new Promise(function (res, rej) {
    const a = document.createElement('audio');
    a.preload = 'metadata';
    a.onloadedmetadata = function () { res(a.duration); URL.revokeObjectURL(a.src); };
    a.onerror = rej;
    a.src = URL.createObjectURL(blob);
  });
}


/* ---------- silence trimming ---------- */
function wavRate(ab) {
  try {
    const dv = new DataView(ab);
    if (dv.byteLength < 44) return 0;
    const riff = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    const wave = String.fromCharCode(dv.getUint8(8), dv.getUint8(9), dv.getUint8(10), dv.getUint8(11));
    if (riff !== 'RIFF' || wave !== 'WAVE') return 0;
    const sr = dv.getUint32(24, true);
    return (sr >= 8000 && sr <= 96000) ? sr : 0;
  } catch (e) { return 0; }
}
async function trimSilence(blob, opt) {
  opt = opt || {};
  const targetGap = opt.gapMs || 180;
  const minPause = opt.minPauseMs || 380;
  const edgePad = opt.edgePadMs || 90;
  const threshDb = opt.threshDb || -50;
  const ab = await blob.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const nativeRate = wavRate(ab);
  let ctx;
  try { ctx = nativeRate ? new AC({ sampleRate: nativeRate }) : new AC(); } catch (e) { ctx = new AC(); }
  const buf = await ctx.decodeAudioData(ab);
  if (ctx.close) ctx.close();
  const sr = buf.sampleRate;
  const data = buf.getChannelData(0);
  const frame = Math.max(1, Math.round(sr * 0.02));
  const nF = Math.floor(data.length / frame);
  if (!nF) return { blob: blob, removedMs: 0 };
  const rms = new Float32Array(nF);
  let peak = 0;
  for (let f = 0; f < nF; f++) {
    let acc = 0;
    const o = f * frame;
    for (let i = 0; i < frame; i++) { const v = data[o + i]; acc += v * v; }
    const r = Math.sqrt(acc / frame);
    rms[f] = r;
    if (r > peak) peak = r;
  }
  if (peak < 0.002) return { blob: blob, removedMs: 0 };
  const th = Math.max(peak * 0.02, Math.pow(10, threshDb / 20));
  const segs = [];
  let inSeg = false, st = 0;
  for (let f = 0; f < nF; f++) {
    const sp = rms[f] > th;
    if (sp && !inSeg) { inSeg = true; st = f; }
    else if (!sp && inSeg) { inSeg = false; segs.push([st, f]); }
  }
  if (inSeg) segs.push([st, nF]);
  if (!segs.length) return { blob: blob, removedMs: 0 };
  const merged = [];
  for (let i = 0; i < segs.length; i++) {
    const s0 = segs[i][0], e0 = segs[i][1];
    const last = merged[merged.length - 1];
    if (last && (s0 - last[1]) * 20 < minPause) last[1] = e0;
    else merged.push([s0, e0]);
  }
  const half = Math.round((targetGap / 1000 * sr) / 2);
  const pad = Math.round(edgePad / 1000 * sr);
  const parts = [];
  for (let i = 0; i < merged.length; i++) {
    const first = i === 0, lastOne = i === merged.length - 1;
    const s = Math.max(0, merged[i][0] * frame - (first ? pad : half));
    const e = Math.min(data.length, merged[i][1] * frame + (lastOne ? pad : half));
    if (e > s) parts.push([s, e]);
  }
  let total = 0;
  for (let i = 0; i < parts.length; i++) total += parts[i][1] - parts[i][0];
  if (total < sr * 0.25 || total > data.length) return { blob: blob, removedMs: 0 };
  const outCtx = new (window.AudioContext || window.webkitAudioContext)();
  const out = outCtx.createBuffer(1, total, sr);
  const dst = out.getChannelData(0);
  let off = 0;
  for (let i = 0; i < parts.length; i++) {
    dst.set(data.subarray(parts[i][0], parts[i][1]), off);
    off += parts[i][1] - parts[i][0];
  }
  if (outCtx.close) outCtx.close();
  const removedMs = Math.round((data.length - total) / sr * 1000);
  return { blob: new Blob([encodeWav(out)], { type: 'audio/wav' }), removedMs: removedMs };
}

/* ---------- UI ---------- */
function go(view) {
  $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + view); });
  $$('.tab').forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-view') === view); });
  try { history.replaceState(null, '', '#' + view); } catch (e) {}
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function renderVoices() {
  const sel = $('#voice');
  const prev = localStorage.getItem(LS_VOICE);
  sel.innerHTML = '';
  const g1 = document.createElement('optgroup');
  g1.label = 'أصوات جاهزة';
  VOICES.forEach(function (v) {
    const o = document.createElement('option');
    o.value = v[0]; o.textContent = v[0] + ' — ' + v[1];
    g1.appendChild(o);
  });
  sel.appendChild(g1);
  const cloned = getCloned();
  if (cloned.length) {
    const g2 = document.createElement('optgroup');
    g2.label = 'أصواتي';
    cloned.forEach(function (v) {
      const o = document.createElement('option');
      o.value = v.id; o.textContent = '🎙️ ' + v.name;
      g2.appendChild(o);
    });
    sel.appendChild(g2);
  }
  sel.value = prev || 'Kore';
  if (!sel.value) sel.value = 'Zephyr';
  updateVoiceDesc();
}
function updateVoiceDesc() {
  const v = $('#voice').value;
  const found = VOICES.filter(function (x) { return x[0] === v; })[0];
  const c = getCloned().filter(function (x) { return x.id === v; })[0];
  $('#voice-desc').textContent = c ? 'صوت منسوخ: ' + c.name : (found ? 'شخصية الصوت: ' + found[1] : '');
  localStorage.setItem(LS_VOICE, v);
}
function renderStyles() {
  const sel = $('#style');
  sel.innerHTML = '';
  STYLES.forEach(function (s) {
    const o = document.createElement('option');
    o.value = s[0]; o.textContent = s[1];
    sel.appendChild(o);
  });
  sel.value = localStorage.getItem(LS_STYLE) || '';
}
function refreshKeyUI() {
  const has = !!key();
  const chip = $('#btn-key-state');
  chip.textContent = has ? 'المفتاح جاهز ✓' : 'المفتاح غير مضاف';
  chip.classList.toggle('on', has);
  $('#nokey-banner').classList.toggle('hidden', has);
  $('#key-input').value = has ? '••••••••••••••••' : '';
  const ck = $('#clone-key-input');
  if (ck) ck.value = localStorage.getItem(LS_CLONE_KEY) ? '••••••••••••••••' : '';
}
async function loadArabicVoices() {
  if (!key()) return go('setup');
  const btn = $('#btn-load-ar');
  btn.disabled = true; btn.textContent = 'جاري التحميل…';
  try {
    const r = await fetch(API + '/voices?page_size=100&language_code=ar-XA', { headers: { 'x-goog-api-key': cloneKey() } });
    const j = await r.json().catch(function () { return null; });
    if (!r.ok) throw new ApiError((j && j.error && j.error.message) || ('HTTP ' + r.status), r.status, j);
    const voices = (j && j.voices) || [];
    const extra = voices.filter(function (v) { return (v.id || v.name) && !VOICES.some(function (x) { return x[0] === v.id; }); });
    if (!extra.length) { btn.textContent = 'مفيش أصوات إضافية'; return; }
    const sel = $('#voice');
    let g = sel.querySelector('optgroup[label="مكتبة الأصوات العربية"]');
    if (!g) { g = document.createElement('optgroup'); g.label = 'مكتبة الأصوات العربية'; sel.appendChild(g); }
    g.innerHTML = '';
    extra.slice(0, 60).forEach(function (v) {
      const id = v.id || v.name;
      const o = document.createElement('option');
      o.value = id;
      o.textContent = (v.display_name || v.displayName || id) + (v.gender ? ' · ' + v.gender : '');
      g.appendChild(o);
    });
    btn.textContent = 'تم (' + g.children.length + ')';
  } catch (e) {
    btn.textContent = 'فشل التحميل';
    setStatus('#status', fmtErr(e), 'err');
  } finally {
    btn.disabled = false;
  }
}


/* ---------- speech to text (in-browser Whisper) ---------- */
const LS_STT = 'vs_stt_model';
let sttPipe = null, sttPipeId = '', sttRec = null, sttChunks = [];
function sttModelId() { return localStorage.getItem(LS_STT) || 'onnx-community/whisper-base'; }
async function getStt() {
  const id = sttModelId();
  if (sttPipe && sttPipeId === id) return sttPipe;
  let device = 'wasm', dtype = 'q8';
  if (navigator.gpu) {
    try {
      const ad = await navigator.gpu.requestAdapter();
      if (ad) {
        device = 'webgpu';
        dtype = (ad.features && ad.features.has && ad.features.has('shader-f16')) ? 'fp16' : 'q8';
      }
    } catch (e) { device = 'wasm'; }
  }
  const size = id.indexOf('small') >= 0 ? '~٢٠٠ ميجا' : '~٤٠ ميجا';
  setStatus('#stt-status', 'بنزّل موديل التفريغ أول مرة (' + size + ') على ' + (device === 'webgpu' ? 'كرت الرسومات' : 'المعالج') + '. بعد كده بيتحفظ في المتصفح.', 'work');
  const mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2');
  mod.env.allowLocalModels = false;
  try {
    sttPipe = await mod.pipeline('automatic-speech-recognition', id, { device: device, dtype: dtype });
  } catch (e) {
    console.warn('webgpu pipeline failed, falling back to wasm', e);
    sttPipe = await mod.pipeline('automatic-speech-recognition', id, { device: 'wasm', dtype: 'q8' });
  }
  sttPipeId = id;
  return sttPipe;
}
async function blobTo16k(blob) {
  const ab = await blob.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC({ sampleRate: 16000 });
  const buf = await ctx.decodeAudioData(ab);
  let data;
  if (buf.numberOfChannels > 1) {
    const a0 = buf.getChannelData(0), b0 = buf.getChannelData(1);
    data = new Float32Array(a0.length);
    for (let i = 0; i < a0.length; i++) data[i] = (a0[i] + b0[i]) / 2;
  } else {
    data = buf.getChannelData(0);
  }
  if (ctx.close) ctx.close();
  return data;
}
async function transcribe(blob) {
  try {
    const data = await blobTo16k(blob);
    if (data.length < 8000) throw new ApiError('التسجيل قصير جدًا، سجّل ٣ ثواني على الأقل.', 0, null);
    const pipe = await getStt();
    setStatus('#stt-status', 'بيفرّغ… (' + Math.round(data.length / 16000) + ' ثانية صوت)', 'work');
    const t0 = performance.now();
    const out = await pipe(data, { language: 'ar', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    let text = '';
    if (out) {
      if (typeof out.text === 'string') text = out.text;
      else if (Array.isArray(out)) text = out.map(function (x) { return x && x.text ? x.text : ''; }).join(' ');
    }
    text = text.trim();
    $('#stt-out').value = text;
    if (text) setStatus('#stt-status', 'تم في ' + secs + ' ثانية.', 'ok');
    else setStatus('#stt-status', 'مفيش كلام واضح في التسجيل.', 'err');
  } catch (e) {
    console.error(e);
    var msg = fmtErr(e);
    if (/import|fetch|network|Failed to/i.test(String(msg) + ' ' + String(e && e.message))) {
      msg = 'مش قادر أنزّل موديل التفريغ. اتأكد من النت وجرّب تاني.';
    }
    setStatus('#stt-status', msg, 'err');
  }
}
async function sttToggleRec() {
  const btn = $('#stt-rec');
  if (sttRec && sttRec.state === 'recording') { sttRec.stop(); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    sttChunks = [];
    const mr = new MediaRecorder(stream);
    sttRec = mr;
    mr.ondataavailable = function (e) { if (e.data && e.data.size) sttChunks.push(e.data); };
    mr.onstop = async function () {
      stream.getTracks().forEach(function (t) { t.stop(); });
      btn.textContent = 'سجّل';
      btn.classList.add('primary');
      const blob = new Blob(sttChunks, { type: sttChunks[0] ? sttChunks[0].type : 'audio/webm' });
      if (blob.size < 1000) { setStatus('#stt-status', 'التسجيل فاضي.', 'err'); return; }
      const a = $('#stt-player');
      a.src = URL.createObjectURL(blob);
      a.classList.remove('hidden');
      await transcribe(blob);
    };
    mr.start();
    btn.textContent = 'وقّف';
    btn.classList.remove('primary');
    setStatus('#stt-status', 'بيسجّل… اتكلم وبعدين اضغط وقّف.', 'work');
  } catch (e) {
    setStatus('#stt-status', 'مش قادر أوصل للميكروفون: ' + (e && e.message ? e.message : e), 'err');
  }
}

/* ---------- wiring ---------- */
document.addEventListener('DOMContentLoaded', function () {
  renderVoices(); renderStyles(); refreshKeyUI(); renderCloned();
  $$('.tab').forEach(function (t) { t.onclick = function () { go(t.getAttribute('data-view')); }; });
  $$('[data-goto]').forEach(function (b) { b.onclick = function () { go(b.getAttribute('data-goto')); }; });
  $('#stt-rec').onclick = sttToggleRec;
  $('#stt-file').onchange = function (e) {
    const f = e.target.files[0];
    if (!f) return;
    const a = $('#stt-player');
    a.src = URL.createObjectURL(f);
    a.classList.remove('hidden');
    transcribe(f);
  };
  $('#stt-copy').onclick = async function () {
    const t = $('#stt-out').value.trim();
    if (!t) return;
    try { await navigator.clipboard.writeText(t); setStatus('#stt-status', 'اتنسخ ✓', 'ok'); }
    catch (e) { $('#stt-out').select(); document.execCommand('copy'); setStatus('#stt-status', 'اتنسخ ✓', 'ok'); }
  };
  $('#stt-clear').onclick = function () { $('#stt-out').value = ''; setStatus('#stt-status', '', ''); };
  $('#stt-model').value = sttModelId();
  try {
    var engEl = document.querySelector('#stt-engine');
    if (engEl) {
      engEl.textContent = (navigator.gpu ? 'المحرك: كرت الرسومات (WebGPU) — أسرع' : 'المحرك: المعالج (wasm) — أبطأ شوية بس شغال على كل الأجهزة');
    }
  } catch (e) {}
  $('#stt-model').onchange = function () {
    localStorage.setItem(LS_STT, $('#stt-model').value);
    sttPipe = null; sttPipeId = '';
    setStatus('#stt-status', 'الموديل اتغير. أول تفريغ هينزّل الموديل الجديد.', '');
  };
  $('#btn-key-state').onclick = function () { go('setup'); };
  $('#txt').addEventListener('input', function () {
    $('#count').textContent = $('#txt').value.length + ' حرف';
  });
  $('#btn-clear').onclick = function () { $('#txt').value = ''; $('#count').textContent = '0 حرف'; };
  $('#btn-sample').onclick = function () { $('#txt').value = SAMPLE; $('#count').textContent = SAMPLE.length + ' حرف'; };
  $('#voice').onchange = updateVoiceDesc;
  $('#style').onchange = function () { localStorage.setItem(LS_STYLE, $('#style').value); };
  $('#trim').checked = localStorage.getItem('vs_trim') !== '0';
  $('#trim').onchange = function () { localStorage.setItem('vs_trim', $('#trim').checked ? '1' : '0'); };
  $('#btn-speak').onclick = speak;
  $('#btn-load-ar').onclick = loadArabicVoices;

  $('#btn-save-key').onclick = async function () {
    const v = $('#key-input').value.trim();
    if (!v || /^•+$/.test(v)) return setStatus('#key-status', 'الصق المفتاح الأول.', 'err');
    localStorage.setItem(LS_KEY, v);
    setStatus('#key-status', 'اتحفظ. بجرّبه…', 'work');
    try { await testKey(v); setStatus('#key-status', 'المفتاح شغال ✓', 'ok'); }
    catch (e) { setStatus('#key-status', 'اتحفظ بس الاختبار فشل: ' + fmtErr(e), 'err'); }
    refreshKeyUI();
  };
  $('#btn-test-key').onclick = async function () {
    if (!key()) return setStatus('#key-status', 'مفيش مفتاح محفوظ.', 'err');
    setStatus('#key-status', 'بجرّب…', 'work');
    try { await testKey(key()); setStatus('#key-status', 'المفتاح شغال ✓', 'ok'); }
    catch (e) { setStatus('#key-status', fmtErr(e), 'err'); }
  };
  $('#btn-del-key').onclick = function () {
    localStorage.removeItem(LS_KEY); refreshKeyUI(); setStatus('#key-status', 'اتمسح.', '');
  };
  $('#btn-save-clone-key').onclick = async function () {
    const v = $('#clone-key-input').value.trim();
    if (!v || /^•+$/.test(v)) return setStatus('#clone-key-status', 'الصق مفتاح مشروع الفوترة.', 'err');
    localStorage.setItem(LS_CLONE_KEY, v);
    setStatus('#clone-key-status', 'اتحفظ. بجرّبه…', 'work');
    try { await testKey(v); setStatus('#clone-key-status', 'المفتاح شغال ✓ — النسخ هيستخدمه.', 'ok'); }
    catch (e) { setStatus('#clone-key-status', 'اتحفظ بس الاختبار فشل: ' + fmtErr(e), 'err'); }
    refreshKeyUI();
  };
  $('#btn-test-clone-key').onclick = async function () {
    const v = localStorage.getItem(LS_CLONE_KEY);
    if (!v) return setStatus('#clone-key-status', 'مفيش مفتاح نسخ محفوظ.', 'err');
    setStatus('#clone-key-status', 'بجرّب…', 'work');
    try { await testKey(v); setStatus('#clone-key-status', 'المفتاح شغال ✓ — النسخ هيستخدمه.', 'ok'); }
    catch (e) { setStatus('#clone-key-status', fmtErr(e), 'err'); }
  };
  $('#btn-del-clone-key').onclick = function () {
    localStorage.removeItem(LS_CLONE_KEY); refreshKeyUI(); setStatus('#clone-key-status', 'اتمسح. النسخ هيرجع لمفتاح التوليد.', '');
  };
  $('#model').onchange = function () { localStorage.setItem(LS_MODEL, $('#model').value); };
  $('#model').value = model();

  $('#rec-source').onclick = function () { state.rec && state.rec.target === 'source' ? stopRec() : startRec('source'); };
  $('#rec-consent').onclick = function () { state.rec && state.rec.target === 'consent' ? stopRec() : startRec('consent'); };
  $('#file-source').onchange = function (e) { if (e.target.files[0]) setBlob('source', e.target.files[0]); };
  $('#file-consent').onchange = function (e) { if (e.target.files[0]) setBlob('consent', e.target.files[0]); };
  $('#btn-clone').onclick = createVoice;
  $('#btn-copy-consent').onclick = function () {
    const t = $('#consent-text').textContent;
    navigator.clipboard.writeText(t).then(function () { setStatus('#consent-state', 'اتنسخت.', 'ok'); });
  };

  var h = (location.hash || '').replace('#', '');
  if (h && document.getElementById('view-' + h)) go(h);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(function () {});
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (sessionStorage.getItem('vs_sw_swapped')) return;
      sessionStorage.setItem('vs_sw_swapped', '1');
      location.reload();
    });
  }
});
