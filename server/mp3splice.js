// Build a new MP3 by splicing time ranges of an existing constant-bitrate MP3, frame by frame,
// with no re-encoding and no external tools. Used to make recordings that repeat a passage
// more times than the original (see DERIVED_AUDIO in index.js) without storing derived audio
// in the repo: the server builds it from the source it already downloads.
//
// Supports MPEG-1 Layer III (what the dhikr recordings are). Cuts land on frame boundaries
// (1152 samples ≈ 26 ms at 44.1 kHz), so they should be placed in silences; any bit-reservoir
// carry-over at a join then only affects a few milliseconds of silence.

const BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const RATES = [44100, 48000, 32000];

/** Byte ranges of every audio frame, skipping ID3v2/ID3v1 tags and any Xing/Info header frame. */
function parseFrames(buf) {
  let p = 0;
  if (buf.toString('latin1', 0, 3) === 'ID3') {
    p = 10 + ((buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9]);
  }
  const frames = [];
  let sampleRate = 0;
  while (p + 4 <= buf.length) {
    if (buf[p] !== 0xff || (buf[p + 1] & 0xe0) !== 0xe0) break; // end of audio (e.g. ID3v1 "TAG")
    const version = (buf[p + 1] >> 3) & 3, layer = (buf[p + 1] >> 1) & 3;
    if (version !== 3 || layer !== 1) throw new Error('only MPEG-1 Layer III is supported');
    const kbps = BITRATES[buf[p + 2] >> 4], rate = RATES[(buf[p + 2] >> 2) & 3], pad = (buf[p + 2] >> 1) & 1;
    if (!kbps || !rate) throw new Error('bad frame header');
    const len = Math.floor((144000 * kbps) / rate) + pad;
    const tag = buf.toString('latin1', p + 36, p + 40);
    if (!(frames.length === 0 && (tag === 'Xing' || tag === 'Info'))) frames.push([p, p + len]);
    sampleRate = rate;
    p += len;
  }
  if (!frames.length) throw new Error('no MP3 frames found');
  return { frames, frameSeconds: 1152 / sampleRate };
}

/**
 * segments: [[startSec, endSec|null], …] in playback order; null end = to the end of the file.
 * Returns a Buffer of the spliced MP3 (no tags).
 */
function spliceMp3(buf, segments) {
  const { frames, frameSeconds } = parseFrames(buf);
  const idx = (t) => Math.min(frames.length, Math.max(0, Math.round(t / frameSeconds)));
  const parts = [];
  for (const [a, b] of segments) {
    const from = idx(a), to = b == null ? frames.length : idx(b);
    if (to <= from) continue;
    parts.push(buf.subarray(frames[from][0], frames[to - 1][1]));
  }
  return Buffer.concat(parts);
}

module.exports = { spliceMp3, parseFrames };
