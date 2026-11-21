import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const ANALYSIS_SAMPLE_RATE = 12000;
const TIMING_EPSILON = 1e-9;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function validateSamples(samples, name) {
  if (!samples || !Number.isSafeInteger(samples.length) || samples.length < 0) {
    throw new TypeError(`${name} must be an array of PCM samples`);
  }
  for (let i = 0; i < samples.length; i++) {
    if (!Number.isFinite(samples[i])) {
      throw new TypeError(`${name} contains non-finite PCM at sample ${i}`);
    }
  }
}

function report(results, sampleRate, toleranceSeconds) {
  const skipped = results.filter((event) => event.passed && event.measuredSeconds === null).length;
  const failed = results.filter((event) => !event.passed).length;
  const audible = results.length - skipped;
  const verified = audible - failed;
  const summary = audible === 0
    ? `No audible events to verify; ${skipped} zero-volume events skipped.`
    : `${failed ? 'Audio sync verification failed' : 'Final-output audio sync verified'}: `
      + `${verified}/${audible} audible events verified, ${failed} failed; ${skipped} zero-volume events skipped.`;
  return { passed: failed === 0, toleranceSeconds, events: results, summary, analysisSampleRate: sampleRate };
}

/**
 * Match decoded output against independent PCM, not mixer arguments or mixed.wav.
 * Confidence is a signal-match score, not a statistical probability. Match a
 * corresponding source peak: AAC can change which cycle of a tone is loudest.
 */
export function verifySignals({
  sampleRate,
  finalSamples,
  baseSamples = [],
  baseVolume = 1,
  events = [],
  duration = finalSamples?.length / sampleRate,
  toleranceSeconds = 0.1,
  searchSeconds = 1,
}) {
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0
    || !Number.isFinite(duration) || duration < 0
    || !Number.isFinite(baseVolume) || baseVolume < 0
    || !Number.isFinite(toleranceSeconds) || toleranceSeconds < 0
    || !Number.isFinite(searchSeconds) || searchSeconds < toleranceSeconds
    || !Array.isArray(events)) {
    throw new TypeError('Invalid sample rate, duration, volume, tolerance, search window, or events');
  }
  validateSamples(finalSamples, 'Final audio');
  validateSamples(baseSamples, 'Base audio');
  const prepared = events.map((event) => {
    const volume = event.volume ?? 1;
    if (!Number.isFinite(event.targetSeconds) || !Number.isFinite(volume) || volume < 0
      || !['sound', 'narration'].includes(event.kind)) {
      throw new TypeError(`Invalid audio event ${event.id ?? ''}`);
    }
    if (volume !== 0) validateSamples(event.samples, `Event ${event.id ?? ''}`);
    return { ...event, volume, start: Math.round(event.targetSeconds * sampleRate) };
  });
  const length = Math.min(finalSamples.length, Math.round(duration * sampleRate));
  // One shared double-precision sum avoids per-event full-timeline copies and
  // cancellation artifacts when removing an event's own expected contribution.
  const expected = new Float64Array(length);
  for (let i = 0; i < Math.min(length, baseSamples.length); i++) {
    expected[i] = baseSamples[i] * baseVolume;
  }
  for (const event of prepared) {
    if (event.volume === 0) continue;
    const begin = Math.max(0, -event.start);
    const end = Math.min(event.samples.length, length - event.start);
    for (let i = begin; i < end; i++) expected[event.start + i] += event.samples[i] * event.volume;
  }
  validateSamples(expected, 'Expected background');

  const results = prepared.map((event) => {
    const result = {
      id: event.id,
      label: event.label ?? event.id ?? event.kind,
      kind: event.kind,
      targetSeconds: event.targetSeconds,
      measuredSeconds: null,
      deviationSeconds: null,
      confidence: 0,
      passed: false,
      message: '',
      expectedPeakSeconds: null,
      actualPeakSeconds: null,
      peakDeviationSeconds: null,
    };
    if (event.volume === 0) {
      result.passed = true;
      result.message = 'Skipped: volume is 0; no audible timing verification was performed.';
      return result;
    }
    const source = event.samples;
    let maximum = 0;
    let peakOffset = 0;
    let sourceEnergy = 0;
    for (let i = 0; i < source.length; i++) {
      const value = source[i] * event.volume;
      if (!Number.isFinite(value)) throw new TypeError(`Non-finite gain-scaled event ${event.id}`);
      sourceEnergy += value * value;
      if (Math.abs(value) > maximum) {
        maximum = Math.abs(value);
        peakOffset = i;
      }
    }
    if (maximum < 1e-7 || sourceEnergy < 1e-14) {
      result.message = 'Silent reference (or silent after stereo-to-mono phase cancellation); audible alignment cannot be verified.';
      return result;
    }
    result.expectedPeakSeconds = event.targetSeconds + peakOffset / sampleRate;
    const activeThreshold = Math.max(1e-7, maximum * 0.005);
    let first = 0;
    let last = source.length - 1;
    while (Math.abs(source[first] * event.volume) < activeThreshold) first++;
    while (Math.abs(source[last] * event.volume) < activeThreshold) last--;
    const context = Math.max(1, Math.round(0.12 * sampleRate));
    const maxWindow = Math.max(32, Math.round(8 * sampleRate));
    let referenceStart = first - context;
    let referenceEnd = Math.min(last + 1 + context, referenceStart + maxWindow);
    // At the left output boundary a long tone's onset has no observable quiet
    // context. Prefer its offset rather than claiming a phase-only alignment.
    if (last + 1 + context - referenceStart > maxWindow
      && event.start + first < context
      && event.start + last + 1 + context <= length) {
      referenceEnd = last + 1 + context;
      referenceStart = referenceEnd - maxWindow;
    }
    referenceStart = Math.max(referenceStart, -event.start);
    referenceEnd = Math.min(referenceEnd, length - event.start);
    const referenceLength = referenceEnd - referenceStart;
    if (referenceLength < Math.max(32, Math.round(0.03 * sampleRate))
      || event.start + first >= length || event.start + last < 0) {
      result.message = 'No sufficient audible reference lies inside the final output.';
      return result;
    }
    const search = Math.round(searchSeconds * sampleRate);
    const minLag = Math.max(-search, -event.start - referenceStart);
    const maxLag = Math.min(search, length - event.start - referenceEnd);
    const windowStart = event.start + minLag + referenceStart;
    const windowEnd = event.start + maxLag + referenceEnd;
    const finalWindow = finalSamples.subarray
      ? finalSamples.subarray(windowStart, windowEnd) : finalSamples.slice(windowStart, windowEnd);
    const expectedWindow = expected.subarray(windowStart, windowEnd);
    const isolated = new Float32Array(windowEnd - windowStart);
    const power = new Float64Array(isolated.length + 1);
    for (let i = 0; i < isolated.length; i++) {
      const ownIndex = windowStart + i - event.start;
      const own = ownIndex >= 0 && ownIndex < source.length ? source[ownIndex] * event.volume : 0;
      // Algebraically final - (base + OTHER dry events). The source here only
      // cancels its entry in expected; a missing event leaves zero, not a copy.
      isolated[i] = finalWindow[i] - expectedWindow[i] + own;
      if (!Number.isFinite(isolated[i])) throw new TypeError('Non-finite isolated audio');
      power[i + 1] = power[i] + isolated[i] * isolated[i];
    }
    const binSize = Math.max(1, Math.round(0.005 * sampleRate));
    const bins = Math.ceil(referenceLength / binSize);
    const envelope = new Float64Array(bins);
    let envelopeEnergy = 0;
    let envelopeSum = 0;
    let envelopeMaximum = 0;
    let referenceEnergy = 0;
    for (let bin = 0; bin < bins; bin++) {
      const begin = referenceStart + bin * binSize;
      const end = Math.min(begin + binSize, referenceEnd);
      let energy = 0;
      for (let i = Math.max(0, begin); i < Math.min(source.length, end); i++) {
        energy += (source[i] * event.volume) ** 2;
      }
      referenceEnergy += energy;
      envelope[bin] = Math.sqrt(energy / (end - begin));
      envelopeEnergy += envelope[bin] ** 2;
      envelopeSum += envelope[bin];
      envelopeMaximum = Math.max(envelopeMaximum, envelope[bin]);
    }
    const envelopeVariance = Math.max(0, envelopeEnergy - envelopeSum * envelopeSum / bins);
    if (referenceEnergy < 1e-14 || envelopeVariance / envelopeEnergy < 0.0025) {
      result.message = 'Ambiguous periodic/flat reference: insufficient observable onset, offset, or envelope variation.';
      return result;
    }
    const quietThreshold = envelopeMaximum * 0.025;
    const activeEnvelopeThreshold = envelopeMaximum * 0.25;
    const quietBins = envelope.filter((value) => value <= quietThreshold).length;
    const hasQuietContext = quietBins >= Math.max(2, Math.round(0.01 * sampleRate / binSize));

    function envelopeMatch(offset) {
      let dot = 0;
      let energy = 0;
      let sum = 0;
      let quietPower = 0;
      let activePower = 0;
      let activeCount = 0;
      for (let bin = 0; bin < bins; bin++) {
        const begin = offset + bin * binSize;
        const count = Math.min(binSize, referenceLength - bin * binSize);
        const meanPower = Math.max(0, (power[begin + count] - power[begin]) / count);
        const value = Math.sqrt(meanPower);
        dot += envelope[bin] * value;
        energy += meanPower;
        sum += value;
        if (envelope[bin] <= quietThreshold) quietPower += meanPower;
        if (envelope[bin] >= activeEnvelopeThreshold) {
          activePower += meanPower;
          activeCount++;
        }
      }
      const variance = Math.max(0, energy - sum * sum / bins);
      const cosine = energy > 0 ? clamp(dot / Math.sqrt(envelopeEnergy * energy), 0, 1) : 0;
      const correlation = variance > energy * 1e-12
        ? clamp((dot - envelopeSum * sum / bins) / Math.sqrt(envelopeVariance * variance), -1, 1) : 0;
      const quietRatio = hasQuietContext
        ? Math.sqrt((quietPower / quietBins) / Math.max(1e-30, activePower / Math.max(1, activeCount))) : 0;
      return { correlation, cosine, quietRatio, score: 0.7 * correlation + 0.3 * cosine };
    }

    const coarse = [];
    const coarseLags = new Set([minLag, maxLag]);
    if (minLag <= 0 && maxLag >= 0) coarseLags.add(0);
    for (let lag = minLag; lag <= maxLag; lag += binSize) coarseLags.add(lag);
    for (const lag of coarseLags) {
      coarse.push({ lag, ...envelopeMatch(event.start + lag + referenceStart - windowStart) });
    }
    coarse.sort((a, b) => b.score - a.score);
    const bands = [];
    const separation = Math.max(binSize * 4, Math.round(0.04 * sampleRate));
    for (const candidate of coarse) {
      if (bands.every((band) => Math.abs(band.lag - candidate.lag) >= separation)) bands.push(candidate);
      if (bands.length === 3) break;
    }
    // Stratified, non-periodic sampling keeps refinement cheap without aliasing
    // a tone whose period happens to divide a fixed decimation stride.
    const pointCount = Math.min(8000, referenceLength);
    const indices = new Int32Array(pointCount);
    const values = new Float64Array(pointCount);
    let sparseEnergy = 0;
    for (let i = 0; i < pointCount; i++) {
      const begin = Math.floor(i * referenceLength / pointCount);
      const end = Math.floor((i + 1) * referenceLength / pointCount);
      indices[i] = begin + (Math.imul(i + 1, 0x9e3779b1) >>> 0) % (end - begin);
      const index = referenceStart + indices[i];
      values[i] = index >= 0 && index < source.length ? source[index] * event.volume : 0;
      sparseEnergy += values[i] ** 2;
    }
    function waveformMatch(offset, sparse) {
      let dot = 0;
      let energy = 0;
      if (sparse) {
        for (let i = 0; i < pointCount; i++) {
          const value = isolated[offset + indices[i]];
          dot += values[i] * value;
          energy += value * value;
        }
      } else {
        for (let i = 0; i < referenceLength; i++) {
          const index = referenceStart + i;
          const reference = index >= 0 && index < source.length ? source[index] * event.volume : 0;
          const value = isolated[offset + i];
          dot += reference * value;
          energy += value * value;
        }
      }
      const referencePower = sparse ? sparseEnergy : referenceEnergy;
      return {
        correlation: energy > 0 && referencePower > 0
          ? clamp(dot / Math.sqrt(referencePower * energy), -1, 1) : 0,
        gain: referencePower > 0 ? dot / referencePower : 0,
      };
    }
    const score = (wave, shape) => 0.55 * wave.correlation + 0.45 * shape.score
      - 0.15 * Math.min(1, shape.quietRatio);
    const fine = [];
    const examined = new Set();
    const radius = binSize + Math.ceil(0.002 * sampleRate);
    for (let band = 0; band < bands.length; band++) {
      const begin = Math.max(minLag, bands[band].lag - radius);
      const end = Math.min(maxLag, bands[band].lag + radius);
      for (let lag = begin; lag <= end; lag++) {
        if (examined.has(lag)) continue;
        examined.add(lag);
        const offset = event.start + lag + referenceStart - windowStart;
        const shape = envelopeMatch(offset);
        const wave = waveformMatch(offset, true);
        fine.push({ lag, offset, band, shape, score: score(wave, shape) });
      }
    }
    fine.sort((a, b) => b.score - a.score);
    const finalists = new Set(fine.slice(0, 16));
    for (let band = 0; band < bands.length; band++) {
      const candidate = fine.find((item) => item.band === band);
      if (candidate) finalists.add(candidate);
    }
    const matches = [...finalists].map((candidate) => {
      const wave = waveformMatch(candidate.offset, false);
      return { ...candidate, wave, score: score(wave, candidate.shape) };
    }).sort((a, b) => b.score - a.score);
    const best = matches[0];
    if (!best) {
      result.message = 'No searchable final-output audio window.';
      return result;
    }
    result.confidence = clamp(Math.sqrt(Math.max(0, best.wave.correlation * best.shape.correlation)), 0, 1);
    if (best.wave.gain < 0.35 || best.wave.gain > 1.8 || best.wave.correlation < 0.75
      || best.shape.correlation < 0.7 || best.shape.cosine < 0.87
      || (hasQuietContext && best.shape.quietRatio > 0.35)) {
      result.message = 'Cannot verify: independent waveform/onset/quiet-context match is inadequate; '
        + 'the event may be missing, masked, clipped, or altered by limiter/AAC processing.';
      return result;
    }
    const ambiguous = matches.some((candidate) => Math.abs(candidate.lag - best.lag) >= sampleRate * 0.05
      && candidate.score >= best.score - 0.015
      && candidate.wave.correlation >= 0.75 && candidate.shape.correlation >= 0.7);
    if (ambiguous) {
      result.message = 'Ambiguous repeating waveform/envelope: no unique asset-start alignment can be established.';
      return result;
    }
    const measuredStart = event.start + best.lag;
    if (measuredStart + first < 0 || measuredStart + last >= length) {
      result.message = 'Audible reference is clipped by the final output; full-event verification is impossible.';
      return result;
    }
    // Validate the entire audible event after choosing the onset, even when the
    // search used an eight-second window. This is a scan, not another allocation.
    let dot = 0;
    let observedEnergy = 0;
    let finalDot = 0;
    let actualMaximum = -1;
    let actualPeak = 0;
    const matchedPeak = measuredStart + peakOffset;
    const peakRadius = Math.max(1, Math.round(0.003 * sampleRate));
    const begin = Math.max(0, measuredStart + Math.min(0, first - context));
    const end = Math.min(length, measuredStart + Math.max(source.length, last + 1 + context));
    for (let index = begin; index < end; index++) {
      const ownIndex = index - event.start;
      const own = ownIndex >= 0 && ownIndex < source.length ? source[ownIndex] * event.volume : 0;
      const observed = finalSamples[index] - expected[index] + own;
      const referenceIndex = index - measuredStart;
      const reference = referenceIndex >= 0 && referenceIndex < source.length
        ? source[referenceIndex] * event.volume : 0;
      dot += observed * reference;
      observedEnergy += observed * observed;
      finalDot += finalSamples[index] * reference;
      if (referenceIndex >= first && referenceIndex <= last
        && Math.abs(index - matchedPeak) <= peakRadius && Math.abs(observed) > actualMaximum) {
        actualMaximum = Math.abs(observed);
        actualPeak = index;
      }
    }
    const fullCorrelation = observedEnergy > 0 ? clamp(dot / Math.sqrt(sourceEnergy * observedEnergy), -1, 1) : 0;
    const fullGain = dot / sourceEnergy;
    result.confidence = Math.min(result.confidence, Math.max(0, fullCorrelation));
    if (fullCorrelation < 0.72 || fullGain < 0.35 || fullGain > 1.8) {
      result.message = 'Cannot verify the complete event waveform; audio is missing, masked, clipped, or nonlinearly altered.';
      return result;
    }
    // A missing OTHER periodic source creates a negative residual, which can
    // resemble this source after a half-period phase shift. Require positive
    // signed evidence in the actual final audio as well, not subtraction alone.
    // Strong cancellation/masking fails conservatively even if PCM math fits.
    if (finalDot / sourceEnergy < 0.1) {
      result.confidence = Math.min(result.confidence, clamp(finalDot / sourceEnergy, 0, 1));
      result.message = 'Cannot verify audible presence in the final audio: subtraction alone produces a match; '
        + 'missing backgrounds, phase cancellation, or masking may be responsible.';
      return result;
    }
    result.measuredSeconds = measuredStart / sampleRate;
    result.deviationSeconds = result.measuredSeconds - event.targetSeconds;
    result.actualPeakSeconds = actualPeak / sampleRate;
    result.peakDeviationSeconds = result.actualPeakSeconds - result.expectedPeakSeconds;
    result.passed = Math.abs(result.deviationSeconds) <= toleranceSeconds + TIMING_EPSILON
      && Math.abs(result.peakDeviationSeconds) <= toleranceSeconds + TIMING_EPSILON
      && actualMaximum >= maximum * 0.15;
    const shift = result.deviationSeconds;
    result.message = result.passed
      ? `Verified start (${shift.toFixed(6)}s deviation) and matched sound peak (${result.peakDeviationSeconds.toFixed(6)}s deviation); source leading silence is retained.`
      : Math.abs(shift) > toleranceSeconds + TIMING_EPSILON
        ? `Audio is ${Math.abs(shift).toFixed(6)}s ${shift < 0 ? 'early' : 'late'}; tolerance is ${toleranceSeconds.toFixed(6)}s.`
        : `The corresponding sound peak could not be verified within ${toleranceSeconds.toFixed(6)}s (peak deviation ${result.peakDeviationSeconds.toFixed(6)}s).`;
    return result;
  });
  return report(results, sampleRate, toleranceSeconds);
}

function readWave(buffer, name) {
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF'
    || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new TypeError(`${name}: expected a RIFF/WAVE PCM file`);
  }
  const riffEnd = buffer.readUInt32LE(4) + 8;
  if (riffEnd > buffer.length || riffEnd < 12) throw new TypeError(`${name}: truncated RIFF file`);
  let format;
  const data = [];
  for (let offset = 12; offset + 8 <= riffEnd;) {
    const tag = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const begin = offset + 8;
    const end = begin + size;
    if (end > riffEnd) throw new TypeError(`${name}: truncated ${tag} chunk`);
    if (tag === 'fmt ') {
      if (size < 16) throw new TypeError(`${name}: invalid format chunk`);
      let encoding = buffer.readUInt16LE(begin);
      if (encoding === 0xfffe) {
        if (size < 40 || buffer.readUInt16LE(begin + 16) < 22) {
          throw new TypeError(`${name}: invalid extensible PCM format`);
        }
        const guidTail = buffer.subarray(begin + 28, begin + 40).toString('hex');
        if (guidTail !== '00001000800000aa00389b71') throw new TypeError(`${name}: unsupported PCM subformat`);
        encoding = buffer.readUInt32LE(begin + 24);
      }
      format = {
        encoding,
        channels: buffer.readUInt16LE(begin + 2),
        sampleRate: buffer.readUInt32LE(begin + 4),
        blockAlign: buffer.readUInt16LE(begin + 12),
        bits: buffer.readUInt16LE(begin + 14),
      };
    } else if (tag === 'data') data.push({ begin, size });
    offset = end + (size & 1);
  }
  if (!format || data.length === 0 || format.channels < 1 || format.sampleRate !== ANALYSIS_SAMPLE_RATE
    || !((format.encoding === 3 && format.bits === 32) || (format.encoding === 1 && format.bits === 16))
    || format.blockAlign !== format.channels * (format.bits / 8)
    || data.some((chunk) => chunk.size % format.blockAlign !== 0)) {
    throw new TypeError(`${name}: expected 12 kHz float32 or int16 PCM with complete sample frames`);
  }
  const frames = data.reduce((total, chunk) => total + chunk.size / format.blockAlign, 0);
  // ffmpeg's mono float WAV usually permits a zero-copy view of the file buffer.
  if (format.encoding === 3 && format.channels === 1 && data.length === 1
    && (buffer.byteOffset + data[0].begin) % 4 === 0) {
    const samples = new Float32Array(buffer.buffer, buffer.byteOffset + data[0].begin, frames);
    validateSamples(samples, name);
    return samples;
  }
  const samples = new Float32Array(frames);
  let frame = 0;
  for (const chunk of data) {
    for (let offset = chunk.begin; offset < chunk.begin + chunk.size; offset += format.blockAlign) {
      let sum = 0;
      for (let channel = 0; channel < format.channels; channel++) {
        const position = offset + channel * (format.bits / 8);
        const value = format.encoding === 3 ? buffer.readFloatLE(position) : buffer.readInt16LE(position) / 32768;
        if (!Number.isFinite(value)) throw new TypeError(`${name}: non-finite PCM sample`);
        sum += value;
      }
      samples[frame++] = sum / format.channels;
    }
  }
  validateSamples(samples, name);
  return samples;
}

export async function verifyAudio({
  ffmpegPath,
  renderedPath,
  baseAudioPath,
  baseVolume = 1,
  events = [],
  duration,
  workDir,
  runFfmpeg,
  onProgress,
}) {
  if (typeof runFfmpeg !== 'function' || !renderedPath || !workDir
    || !Number.isFinite(duration) || duration <= 0 || !Array.isArray(events)
    || !Number.isFinite(baseVolume) || baseVolume < 0) {
    throw new TypeError('verifyAudio requires renderedPath, workDir, duration, and runFfmpeg');
  }
  // ffmpegPath is deliberately not spawned here: the injected runner owns
  // process cancellation, progress parsing, and stdout/stderr capture.
  void ffmpegPath;
  await mkdir(workDir, { recursive: true });
  const prefix = `audio-verification-${randomUUID()}`;
  async function extract(input, suffix, limit) {
    const output = path.join(workDir, `${prefix}-${suffix}.wav`);
    const args = ['-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-i', input,
      '-map', '0:a:0', '-vn'];
    if (limit) args.push('-t', String(duration));
    args.push('-ac', '1', '-ar', String(ANALYSIS_SAMPLE_RATE), '-c:a', 'pcm_f32le', '-f', 'wav', output);
    await runFfmpeg(args, { cwd: workDir, duration, onProgress, onLog: () => {}, signal: undefined });
    return readWave(await readFile(output), suffix);
  }
  // Keep uniquely named verification artifacts. Never remove renderer inputs,
  // shared files, or the caller's workDir, even when extraction fails.
  const finalSamples = await extract(renderedPath, 'final', true);
  const baseSamples = baseAudioPath && baseVolume !== 0 ? await extract(baseAudioPath, 'base', true) : [];
  const prepared = [];
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const samples = (event.volume ?? 1) === 0 ? [] : await extract(event.filePath, `event-${i}`, false);
    prepared.push({ ...event, samples });
  }
  return verifySignals({ sampleRate: ANALYSIS_SAMPLE_RATE, finalSamples, baseSamples, baseVolume,
    events: prepared, duration, toleranceSeconds: 0.1, searchSeconds: 1 });
}
