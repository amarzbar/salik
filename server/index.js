const express = require('express');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { spliceMp3 } = require('./mp3splice');
const push = require('./push');
const scheduler = require('./scheduler');

const app = express();
const PORT = process.env.PORT || 3011;
const DIST_DIR = path.join(__dirname, '..', 'dist');

app.use(express.json({ limit: '2mb' }));

// ── State sync (single-user: whole AppState blob) ──────────────────
app.get('/api/state', (req, res) => {
  const state = store.getState();
  res.json({ state });
});

// A push names the server version it was based on (`base`, the updatedAt of
// the copy the device last synced with). If another device has written since,
// the push is refused with the current state so the device can merge and try
// again, instead of overwriting newer data. Pushes without a base (app builds
// from before this check) are refused too once the server has data.
app.put('/api/state', (req, res) => {
  const { state, base } = req.body || {};
  if (!state || typeof state !== 'object') {
    return res.status(400).json({ error: 'missing state' });
  }
  const current = store.getState();
  if (current) {
    const currentAt = typeof current.updatedAt === 'number' ? current.updatedAt : 0;
    if (base !== currentAt) return res.status(409).json({ state: current });
  }
  store.setState(state);
  res.json({ ok: true });
});

// ── Push notifications ──────────────────────────────────────────────
app.get('/api/push/vapid-public-key', (req, res) => {
  res.json({ publicKey: push.vapidKeys.publicKey });
});

app.post('/api/push/subscribe', (req, res) => {
  const sub = req.body;
  if (!sub?.endpoint) return res.status(400).json({ error: 'invalid subscription' });
  store.addSubscription(sub);
  res.json({ ok: true });
});

app.post('/api/push/unsubscribe', (req, res) => {
  const { endpoint } = req.body || {};
  if (endpoint) store.removeSubscription(endpoint);
  res.json({ ok: true });
});

app.post('/api/push/test', async (req, res) => {
  await push.sendToAll({ title: 'Salik', body: 'Test notification', url: '/' });
  res.json({ ok: true });
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ── Dhikr texts (PDFs from shaykhfaisal.com, cached on first open) ──
// Kept out of the repo: fetched from the Shaykh's site once, then served
// from the data volume so they still open when the site is slow or down.
const TEXT_SOURCES = {
  wirdul_aam: 'https://shaykhfaisal.com/wp-content/uploads/2021/01/AL-WIRDUL-AAM-DHIKR.pdf',
  salat_taziyyah: 'https://shaykhfaisal.com/wp-content/uploads/2021/01/AL-SALAT-AL-TAAZIYYAH-DHIKR.pdf',
  hasbunallah: 'https://shaykhfaisal.com/wp-content/uploads/2021/01/HASBUNALLAH-DHIKR.pdf',
  hizbul_bahr: 'https://shaykhfaisal.com/wp-content/uploads/2021/03/HIZBUL-BAHR-DHIKR.pdf',
  latifiyyah: 'https://shaykhfaisal.com/wp-content/uploads/2021/01/AL-LATIFIYYAH-DHIKR.pdf',
  mashishiyyah: 'https://shaykhfaisal.com/wp-content/uploads/2021/03/SALAWAAT-05-AL-SALAT-AL-MASHISHIYYAH-06-Text-Arabic-English-Transliteration.pdf',
};
const TEXTS_DIR = path.join(store.DATA_DIR, 'texts');
// Texts that aren't on the Shaykh's site ship with the app in server/texts/.
const BUNDLED_TEXTS = new Set(['dua_after_dhikr']);

app.get('/api/texts/:id.pdf', async (req, res) => {
  if (BUNDLED_TEXTS.has(req.params.id)) {
    return res.type('application/pdf').sendFile(path.join(__dirname, 'texts', `${req.params.id}.pdf`));
  }
  const src = TEXT_SOURCES[req.params.id];
  if (!src) return res.status(404).end();
  const file = path.join(TEXTS_DIR, `${req.params.id}.pdf`);
  try {
    if (!fs.existsSync(file)) {
      const r = await fetch(src);
      if (!r.ok) return res.status(502).json({ error: `source returned ${r.status}` });
      fs.mkdirSync(TEXTS_DIR, { recursive: true });
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    }
    res.type('application/pdf').sendFile(file);
  } catch (err) {
    res.status(502).json({ error: 'could not fetch text' });
  }
});

// ── Dhikr audio (recitations from shaykhfaisal.com, cached on first play) ──
// Same pattern as the texts: fetched from the Shaykh's site once, then served from the data
// volume. Serving it from our own origin is what lets the app save a copy on the device for
// offline listening (the site doesn't allow cross-origin downloads). sendFile handles Range
// requests, so the player can still stream and seek before the copy is saved.
const AUDIO_SOURCES = {
  wirdul_aam: 'https://shaykhfaisal.com/wp-content/uploads/custom/AL-WIRDUL-AAM.mp3',
  salat_taziyyah: 'https://shaykhfaisal.com/wp-content/uploads/2020/11/AL-SALAT-AL-TAAZIYYAH-DHIKR.mp3',
  hasbunallah: 'https://shaykhfaisal.com/wp-content/uploads/custom/HASBUNALLAH.mp3',
  hizbul_bahr: 'https://shaykhfaisal.com/wp-content/uploads/custom/HizbulBahar.mp3',
  latifiyyah: 'https://shaykhfaisal.com/wp-content/uploads/custom/AL-LATIFIYYAH.mp3',
  mashishiyyah: 'https://shaykhfaisal.com/wp-content/uploads/2021/01/AL-SALAT-AL-MASHISHIYYAH-03.mp3',
};
const AUDIO_DIR = path.join(store.DATA_DIR, 'audio');

// Recordings built on the server from a downloaded source, by splicing its frames (no
// re-encoding; see mp3splice.js), so derived audio never has to live in the repo.
// Salatut Ta'ziyah is recited 11 times, but the source recording has the opening
// (ta'awwudh + basmala) and only 3 repetitions. Boundaries were found by transcribing the
// recording (Whisper, with timestamps) and taking the quietest point of the pause before each
// "Allāhumma ṣalli…": 7.29 s, 47.15 s, 88.72 s. The result is the opening, the 1st
// repetition, the 2nd ×9, then the 3rd (it carries the recording's closing cadence) = 11,
// 7:41 long. Verified: 11 starts and 11 endings when transcribed, no decode errors, and
// every join sits in silence.
const TAZIYAH_CUTS = [7.29, 47.15, 88.72];
const DERIVED_AUDIO = {
  salat_taziyyah_x11: {
    from: 'salat_taziyyah',
    segments: [
      [0, TAZIYAH_CUTS[0]],
      [TAZIYAH_CUTS[0], TAZIYAH_CUTS[1]],
      ...Array(9).fill([TAZIYAH_CUTS[1], TAZIYAH_CUTS[2]]),
      [TAZIYAH_CUTS[2], null],
    ],
  },
};
const audioJobs = new Map(); // id -> in-flight download/build, so parallel requests share one

function writeAtomic(file, buf) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file); // never serve a half-written file
}

// Make sure the recording is on disk (download it, or build it from its source); return its path.
function ensureAudio(id) {
  const file = path.join(AUDIO_DIR, `${id}.mp3`);
  if (fs.existsSync(file)) return Promise.resolve(file);
  if (!audioJobs.has(id)) {
    audioJobs.set(id, (async () => {
      const derived = DERIVED_AUDIO[id];
      if (derived) {
        const src = await ensureAudio(derived.from);
        writeAtomic(file, spliceMp3(fs.readFileSync(src), derived.segments));
      } else {
        const r = await fetch(AUDIO_SOURCES[id]);
        if (!r.ok) throw new Error(`source returned ${r.status}`);
        writeAtomic(file, Buffer.from(await r.arrayBuffer()));
      }
      return file;
    })().finally(() => audioJobs.delete(id)));
  }
  return audioJobs.get(id);
}

app.get('/api/audio/:id.mp3', async (req, res) => {
  const id = req.params.id;
  if (!AUDIO_SOURCES[id] && !DERIVED_AUDIO[id]) return res.status(404).end();
  try {
    const file = await ensureAudio(id);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.type('audio/mpeg').sendFile(file);
  } catch (err) {
    res.status(502).json({ error: 'could not fetch audio' });
  }
});

// ── Voice notes: speech-to-text via the local Whisper service ───────
// The browser records with MediaRecorder (audio/mp4 on iOS, audio/webm
// elsewhere) and posts the raw bytes here; we forward them to the
// `whisper` container (speaches, OpenAI-compatible API, CPU) on the
// compose network. Audio never leaves mavis.
const WHISPER_URL = process.env.WHISPER_URL || 'http://whisper:8000';
const WHISPER_MODEL = process.env.WHISPER_MODEL || 'Systran/faster-whisper-small';
// Nudges Whisper towards the spellings used in the app.
const WHISPER_PROMPT =
  'Journal note. Salah, Fajr, Dhuhr, Asr, Maghrib, Isha, dhikr, Wirdul Aam, Hizbul Bahr, ' +
  "Salawat, Shaykh, Sayyid, Sidi, Tariqah, halaqah, du'a, InshaAllah, Alhamdulillah, SubhanAllah, MashaAllah.";

async function whisperTranscribe(buf, type) {
  const ext = type.includes('mp4') || type.includes('m4a') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([buf], { type }), `note.${ext}`);
  form.append('model', WHISPER_MODEL);
  form.append('prompt', WHISPER_PROMPT);
  form.append('response_format', 'json');
  return fetch(`${WHISPER_URL}/v1/audio/transcriptions`, { method: 'POST', body: form });
}

app.post('/api/transcribe', express.raw({ type: 'audio/*', limit: '25mb' }), async (req, res) => {
  if (!req.body?.length) return res.status(400).json({ error: 'no audio' });
  const type = req.get('content-type') || 'audio/webm';
  try {
    let r = await whisperTranscribe(req.body, type);
    if (r.status === 404) {
      // First use: the model isn't downloaded yet. Fetch it, then retry once.
      await fetch(`${WHISPER_URL}/v1/models/${WHISPER_MODEL}`, { method: 'POST' });
      r = await whisperTranscribe(req.body, type);
    }
    if (!r.ok) {
      console.error('[transcribe] whisper', r.status, (await r.text()).slice(0, 300));
      return res.status(502).json({ error: 'transcription failed' });
    }
    const { text } = await r.json();
    res.json({ text: (text || '').trim() });
  } catch (err) {
    console.error('[transcribe]', err.message);
    res.status(502).json({ error: 'transcription service unavailable' });
  }
});

// ── Static frontend ─────────────────────────────────────────────────
app.use(express.static(DIST_DIR));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).end();
  res.sendFile(path.join(DIST_DIR, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Salik server listening on :${PORT}`);
  scheduler.start();
});
