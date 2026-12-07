const header = 44;
const framesPerMs = 24;
const windowFrames = 5 * framesPerMs;
const markedBreak = /…|\.{3}|。{2}|[—–]|\n/u;
const directedPause = /[（(【\[]\s*(?:停顿|停一下|停一停|pause|silence)|<break\b/iu;

// The synthesizer may leave placeholder lengths in a finalized PCM header.
// The downloader checks the HTTP length before repairing those two fields.
export function isMonoChatWave(wav) {
  return wav.length > header && wav.length % 2 === 0 && wav.toString('latin1', 0, 4) === 'RIFF'
    && wav.toString('latin1', 8, 16) === 'WAVEfmt ' && wav.readUInt32LE(16) === 16
    && wav.readUInt16LE(20) === 1 && wav.readUInt16LE(22) === 1 && wav.readUInt32LE(24) === 24_000
    && wav.readUInt32LE(28) === 48_000 && wav.readUInt16LE(32) === 2 && wav.readUInt16LE(34) === 16
    && wav.toString('latin1', 36, 40) === 'data';
}

// Find sustained near-silence even when its samples fluctuate around a small
// noise floor. Reject a window with any transient or audible sustained energy.
function quietWindow(wav, start, end) {
  let energy = 0;
  for (let i = start; i < end; i++) {
    const sample = wav.readInt16LE(header + 2 * i);
    if (Math.abs(sample) > 64) return false;
    energy += sample * sample;
  }
  return energy <= 13 ** 2 * (end - start);
}

// Mutates an owned, complete PCM buffer. Preserve virtually silent pauses
// under 180 ms and edit only the middle of longer ones, leaving both onsets
// and trailing breaths intact. Other RIFF layouts retain all their metadata.
export function polishBailianWave(wav, text) {
  if (!isMonoChatWave(wav) || wav.readUInt32LE(4) !== wav.length - 8 || wav.readUInt32LE(40) !== wav.length - header) return wav;
  const frames = (wav.length - header) / 2;
  const marked = markedBreak.test(text);
  const directed = directedPause.test(text);
  let source = 0, written = 0, quietStart = 0;
  function trimQuiet(end) {
    const length = end - quietStart;
    if (length <= 180 * framesPerMs || length === frames) return;
    let left, drop;
    if (quietStart === 0 || end === frames) {
      drop = length - 150 * framesPerMs;
      left = quietStart === 0 ? 0 : end - drop;
    } else {
      // Without phoneme timestamps, protect long expressive beats throughout
      // a marked passage, plus every explicit stage direction. For everyday
      // prose a 300 ms gap becomes 240 ms, a 600 ms gap about 339 ms.
      if (directed || (marked && length >= 450 * framesPerMs)) return;
      const excess = length - 180 * framesPerMs;
      const first = Math.min(excess, 260 * framesPerMs);
      drop = Math.round((first * 0.50 + (excess - first) * 0.82) * (marked ? 0.35 : 1));
      if (!drop) return;
      left = quietStart + Math.floor((length - drop) / 2);
      const right = left + drop;
      // Keep a smooth join even if the quiet floor has a slight DC offset.
      const blend = Math.min(4 * framesPerMs, drop, end - right);
      for (let i = 0; i < blend; i++) {
        const a = wav.readInt16LE(header + 2 * (left + i));
        const offset = header + 2 * (right + i);
        const b = wav.readInt16LE(offset);
        wav.writeInt16LE(Math.round(a + (b - a) * (i + 1) / blend), offset);
      }
    }
    wav.copyWithin(header + 2 * written, header + 2 * source, header + 2 * left);
    written += left - source;
    source = left + drop;
  }
  for (let start = 0; start < frames; start += windowFrames) {
    const end = Math.min(start + windowFrames, frames);
    if (!quietWindow(wav, start, end)) {
      trimQuiet(start);
      quietStart = end;
    }
  }
  trimQuiet(frames);
  if (!source) return wav;
  wav.copyWithin(header + 2 * written, header + 2 * source);
  const size = header + 2 * (written + frames - source);
  wav.writeUInt32LE(size - 8, 4);
  wav.writeUInt32LE(size - header, 40);
  return wav.subarray(0, size);
}
