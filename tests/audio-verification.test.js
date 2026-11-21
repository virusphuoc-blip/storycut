import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { verifyAudio, verifySignals } from '../server/audio-verification.js';

const sampleRate = 12000;
const duration = 4;
const temporaryRoot = path.resolve('data', 'unit-tests');
await mkdir(temporaryRoot, { recursive: true });

function pulse({ length = 0.6, frequency = 380, sweep = 1900, silence = 0, amplitude = 0.35, seed = 1 } = {}) {
  const samples = new Float32Array(Math.round((length + silence) * sampleRate));
  const offset = Math.round(silence * sampleRate);
  for (let i = offset; i < samples.length; i++) {
    const time = (i - offset) / sampleRate;
    const position = time / length;
    const window = Math.sin(Math.PI * position) ** 2;
    const syllables = 0.65 + 0.35 * Math.sin(2 * Math.PI * (3.7 + seed) * time + seed);
    const chirp = Math.sin(2 * Math.PI * (frequency * time + sweep * time * time / 2));
    const harmonic = 0.18 * Math.sin(2 * Math.PI * (frequency * 1.73 * time + sweep * time * time / 5) + seed);
    samples[i] = amplitude * window * syllables * (chirp + harmonic);
  }
  return samples;
}

function baseTrack() {
  return Float32Array.from({ length: duration * sampleRate }, (_, i) => {
    const time = i / sampleRate;
    return 0.07 * Math.sin(2 * Math.PI * (83 * time + 2 * time * time))
      + 0.025 * Math.sin(2 * Math.PI * 233 * time) * (0.6 + 0.4 * Math.cos(time * 9));
  });
}

function mix(base, events, shifts = {}, absent = new Set(), baseVolume = 0.8) {
  const final = Float32Array.from(base, (value) => value * baseVolume);
  for (const event of events) {
    if (absent.has(event.id)) continue;
    const start = Math.round((event.targetSeconds + (shifts[event.id] ?? 0)) * sampleRate);
    for (let i = Math.max(0, -start); i < event.samples.length && start + i < final.length; i++) {
      final[start + i] += event.samples[i] * (event.volume ?? 1);
    }
  }
  return final;
}

function fixture() {
  const baseSamples = baseTrack();
  const events = [
    { id: 'voice', label: 'Narration', kind: 'narration', targetSeconds: 0.7, volume: 0.8,
      samples: pulse({ length: 0.9, frequency: 190, sweep: 1700, seed: 2 }) },
    { id: 'effect', label: 'Sound effect', kind: 'sound', targetSeconds: 2.2, volume: 0.65,
      samples: pulse({ frequency: 930, sweep: 2700, seed: 5 }) },
  ];
  return { sampleRate, duration, baseSamples, baseVolume: 0.8, events, finalSamples: mix(baseSamples, events) };
}

function close(actual, expected, tolerance = 1 / sampleRate) {
  assert.ok(actual !== null && Math.abs(actual - expected) <= tolerance + 1e-9,
    `Expected ${actual} to be within ${tolerance}s of ${expected}`);
}

test('exact encoded-signal surrogate with background, narration, and distinct SFX passes', () => {
  const report = verifySignals(fixture());
  assert.equal(report.passed, true, report.summary);
  assert.equal(report.toleranceSeconds, 0.1);
  assert.equal(report.analysisSampleRate, sampleRate);
  for (const event of report.events) {
    assert.equal(event.passed, true, event.message);
    close(event.measuredSeconds, event.targetSeconds);
    assert.ok(event.confidence > 0.95);
    close(event.actualPeakSeconds, event.expectedPeakSeconds);
  }
});

test('a +0.25s final-output shift fails and measures the actual late asset start', () => {
  const input = fixture();
  input.finalSamples = mix(input.baseSamples, input.events, { voice: 0.25 });
  const report = verifySignals(input);
  assert.equal(report.passed, false);
  close(report.events[0].deviationSeconds, 0.25);
  close(report.events[0].measuredSeconds, input.events[0].targetSeconds + 0.25);
  assert.match(report.events[0].message, /late/);
  assert.equal(report.events[1].passed, true);
});

test('a -0.18s final-output shift fails and measures the actual early asset start', () => {
  const input = fixture();
  input.finalSamples = mix(input.baseSamples, input.events, { effect: -0.18 });
  const report = verifySignals(input);
  assert.equal(report.passed, false);
  close(report.events[1].deviationSeconds, -0.18);
  assert.match(report.events[1].message, /early/);
});

test('missing event is not fabricated by expected background subtraction', () => {
  const input = fixture();
  input.finalSamples = mix(input.baseSamples, input.events, {}, new Set(['voice']));
  const report = verifySignals(input);
  assert.equal(report.passed, false);
  assert.equal(report.events[0].passed, false);
  assert.equal(report.events[0].measuredSeconds, null);
  assert.equal(report.events[0].actualPeakSeconds, null);
  assert.match(report.events[0].message, /missing|inadequate/);
  assert.equal(report.events[1].passed, true);
});

test('silent nonzero-volume event fails rather than being called verified', () => {
  const input = fixture();
  input.events[0].samples = new Float32Array(sampleRate);
  input.finalSamples = mix(input.baseSamples, input.events);
  const report = verifySignals(input);
  assert.equal(report.passed, false);
  assert.equal(report.events[0].measuredSeconds, null);
  assert.match(report.events[0].message, /Silent reference/);
});

test('overlapping distinct dry events both match after independent isolation', () => {
  const input = fixture();
  input.events[1].targetSeconds = 0.97;
  input.finalSamples = mix(input.baseSamples, input.events);
  const report = verifySignals(input);
  assert.equal(report.passed, true, report.events.map((event) => event.message).join('\n'));
  for (const event of report.events) close(event.measuredSeconds, event.targetSeconds);
});

test('leading silence is retained in equivalent asset start and reference peak timing', () => {
  const input = fixture();
  input.events[0].samples = pulse({ silence: 0.43, length: 0.6, frequency: 240, seed: 7 });
  input.finalSamples = mix(input.baseSamples, input.events, { voice: 0.25 });
  const report = verifySignals(input);
  const event = report.events[0];
  assert.equal(event.passed, false);
  close(event.measuredSeconds, input.events[0].targetSeconds + 0.25);
  assert.ok(event.expectedPeakSeconds > event.targetSeconds + 0.43);
  close(event.actualPeakSeconds - event.expectedPeakSeconds, 0.25);
});

test('zero-volume events are explicitly skipped and not counted as audible checked', () => {
  const input = fixture();
  input.events[0].volume = 0;
  input.events[0].samples = [];
  input.finalSamples = mix(input.baseSamples, input.events);
  const report = verifySignals(input);
  assert.equal(report.passed, true);
  assert.equal(report.events[0].measuredSeconds, null);
  assert.equal(report.events[0].confidence, 0);
  assert.match(report.events[0].message, /Skipped.*no audible timing verification/);
  assert.match(report.summary, /1\/1 audible events verified.*1 zero-volume events skipped/);
});

test('periodic sine cannot alias a +0.25s onset shift into an on-time result', () => {
  const source = Float32Array.from({ length: sampleRate }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 600 * i / sampleRate));
  const events = [{ id: 'tone', kind: 'sound', targetSeconds: 1, volume: 1, samples: source }];
  const baseSamples = new Float32Array(duration * sampleRate);
  const finalSamples = mix(baseSamples, events, { tone: 0.25 });
  const report = verifySignals({ sampleRate, duration, baseSamples, events, finalSamples });
  assert.equal(report.passed, false, report.events[0].message);
  if (report.events[0].measuredSeconds !== null) close(report.events[0].deviationSeconds, 0.25, 0.003);
});

test('AAC-like cycle amplitude changes match the corresponding peak, not a later global maximum', () => {
  const source = Float32Array.from({ length: Math.round(sampleRate * 0.5) }, (_, i) => {
    const fade = Math.min(1, i / 120, (sampleRate * 0.5 - i) / 120);
    return 0.2 * fade * Math.sin(2 * Math.PI * 880 * i / sampleRate);
  });
  const events = [{ id: 'beep', kind: 'sound', targetSeconds: 1, volume: 1, samples: source }];
  const baseSamples = new Float32Array(duration * sampleRate);
  const finalSamples = mix(baseSamples, events);
  for (let i = 0; i < source.length; i++) {
    const time = i / sampleRate;
    finalSamples[sampleRate + i] *= 1 + 0.008 * Math.exp(-(((time - 0.4) / 0.025) ** 2));
  }
  const report = verifySignals({ sampleRate, duration, baseSamples, finalSamples, events });
  assert.equal(report.passed, true, report.events[0].message);
  close(report.events[0].measuredSeconds, 1);
  assert.ok(Math.abs(report.events[0].peakDeviationSeconds) <= 0.005);
});

test('a continuous phase-matched sine without the reference onset/quiet context fails', () => {
  const source = Float32Array.from({ length: sampleRate }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 600 * i / sampleRate));
  const finalSamples = Float32Array.from({ length: duration * sampleRate }, (_, i) => source[i % source.length]);
  const report = verifySignals({ sampleRate, duration, finalSamples,
    events: [{ id: 'tone', kind: 'sound', volume: 1, targetSeconds: 1, samples: source }] });
  assert.equal(report.passed, false);
  assert.equal(report.events[0].measuredSeconds, null);
  assert.match(report.events[0].message, /context|Ambiguous/);
});

test('missing overlapping periodic sources cannot fabricate audible matches from negative backgrounds', () => {
  const source = Float32Array.from({ length: sampleRate }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 600 * i / sampleRate));
  const events = [
    { id: 'missing-a', kind: 'sound', volume: 1, targetSeconds: 1, samples: source },
    { id: 'missing-b', kind: 'sound', volume: 1, targetSeconds: 1.01, samples: source },
  ];
  const report = verifySignals({ sampleRate, duration, finalSamples: new Float32Array(duration * sampleRate), events });
  assert.equal(report.passed, false);
  for (const event of report.events) {
    assert.equal(event.passed, false, event.message);
    assert.equal(event.measuredSeconds, null);
    assert.equal(event.confidence, 0);
    assert.match(event.message, /audible presence|inadequate/);
  }
});

test('0.1s tolerance uses floating epsilon, not an extra sample or millisecond allowance', () => {
  const input = fixture();
  input.events = [input.events[0]];
  input.finalSamples = mix(input.baseSamples, input.events, { voice: 0.1 });
  assert.equal(verifySignals(input).passed, true);
  input.finalSamples = mix(input.baseSamples, input.events, { voice: 0.1 + 1 / sampleRate });
  const report = verifySignals(input);
  assert.equal(report.passed, false);
  close(report.events[0].deviationSeconds, 0.1 + 1 / sampleRate);
});

test('AAC-like small noise remains verifiable but strong masking fails closed', () => {
  const input = fixture();
  let state = 123;
  const noise = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000 - 0.5;
  };
  input.finalSamples = Float32Array.from(input.finalSamples, (value) => value * 0.99 + noise() * 0.0004);
  assert.equal(verifySignals(input).passed, true);
  input.finalSamples = Float32Array.from(input.finalSamples, (value) => value + noise() * 0.8);
  const report = verifySignals(input);
  assert.equal(report.passed, false);
  assert.ok(report.events.every((event) => !event.passed));
});

test('clipped audible extent and non-finite PCM are not accepted', () => {
  const input = fixture();
  input.events = [input.events[0]];
  input.events[0].targetSeconds = 3.6;
  input.finalSamples = mix(input.baseSamples, input.events);
  assert.equal(verifySignals(input).passed, false);
  input.finalSamples[0] = Number.NaN;
  assert.throws(() => verifySignals(input), /non-finite PCM/);
});

test('500-second audio with 51 narration regions and 12 effects verifies at full analysis rate', () => {
  const filmDuration = 500;
  const baseSamples = Float32Array.from({ length: filmDuration * sampleRate }, (_, index) => 0.025 * Math.sin(2 * Math.PI * 123 * index / sampleRate));
  const events = [
    ...Array.from({ length: 51 }, (_, index) => ({
      id: `line-${index}`, label: `Narration ${index + 1}`, kind: 'narration', volume: 0.8,
      targetSeconds: 2 + index * 9,
      samples: pulse({ length: 0.5, frequency: 190 + (index % 10) * 105, sweep: 1700 + index * 5, seed: index + 2 }),
    })),
    ...Array.from({ length: 12 }, (_, index) => ({
      id: `sound-${index}`, label: `Sound ${index + 1}`, kind: 'sound', volume: 0.65,
      targetSeconds: 5 + index * 40,
      samples: pulse({ length: 0.25, frequency: 930 + index * 60, sweep: 2700, seed: index + 60 }),
    })),
  ];
  const report = verifySignals({ sampleRate, duration: filmDuration, baseSamples, baseVolume: 0.8, events, finalSamples: mix(baseSamples, events) });
  assert.equal(report.passed, true, report.summary);
  assert.equal(report.events.length, 63);
  for (const event of report.events) {
    close(event.measuredSeconds, event.targetSeconds);
    assert.ok(Math.abs(event.peakDeviationSeconds) <= 0.1);
  }
});

function wave(samples, { integer = false, extensible = false, oddChunk = true, nonFinite = false } = {}) {
  const chunk = (tag, bytes) => {
    const buffer = Buffer.alloc(8 + bytes.length + (bytes.length & 1));
    buffer.write(tag, 0, 'ascii');
    buffer.writeUInt32LE(bytes.length, 4);
    bytes.copy(buffer, 8);
    return buffer;
  };
  const format = Buffer.alloc(extensible ? 40 : 16);
  format.writeUInt16LE(extensible ? 0xfffe : integer ? 1 : 3, 0);
  format.writeUInt16LE(1, 2);
  format.writeUInt32LE(sampleRate, 4);
  format.writeUInt32LE(sampleRate * (integer ? 2 : 4), 8);
  format.writeUInt16LE(integer ? 2 : 4, 12);
  format.writeUInt16LE(integer ? 16 : 32, 14);
  if (extensible) {
    format.writeUInt16LE(22, 16);
    format.writeUInt16LE(integer ? 16 : 32, 18);
    format.writeUInt32LE(4, 20);
    format.writeUInt32LE(integer ? 1 : 3, 24);
    Buffer.from('00001000800000aa00389b71', 'hex').copy(format, 28);
  }
  const pcm = Buffer.alloc(samples.length * (integer ? 2 : 4));
  for (let i = 0; i < samples.length; i++) {
    if (integer) pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(0.999969, samples[i])) * 32768), i * 2);
    else pcm.writeFloatLE(nonFinite && i === 0 ? Number.NaN : samples[i], i * 4);
  }
  const chunks = [chunk('fmt ', format)];
  if (oddChunk) chunks.push(chunk('JUNK', Buffer.from([1, 2, 3])), chunk('LIST', Buffer.from('metadata')));
  chunks.push(chunk('data', pcm));
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WAVE', 8, 'ascii');
  return Buffer.concat([header, body]);
}

test('verifyAudio extracts the FINAL MP4 and independent sources, parses extra WAV chunks, and keeps own artifacts', async () => {
  const workDir = await mkdtemp(path.join(temporaryRoot, 'audio-verifier-test-'));
  try {
    const input = fixture();
    const paths = new Map([
      ['final.mp4', wave(input.finalSamples, { extensible: true })],
      ['original-base.wav', wave(input.baseSamples, { integer: true })],
      ['dry-voice.wav', wave(input.events[0].samples, { integer: true })],
      ['dry-effect.wav', wave(input.events[1].samples)],
    ]);
    const calls = [];
    const untouched = path.join(workDir, 'mixed.wav');
    await writeFile(untouched, 'renderer-owned sentinel');
    let progressCalls = 0;
    const onProgress = () => progressCalls++;
    const runFfmpeg = async (args, options) => {
      calls.push({ args, options });
      const source = args[args.indexOf('-i') + 1];
      assert.ok(paths.has(source), `Unexpected input ${source}`);
      assert.equal(options.cwd, workDir);
      assert.equal(options.duration, duration);
      assert.equal(options.onProgress, onProgress);
      options.onLog('captured ffmpeg output');
      options.onProgress(1);
      await writeFile(args.at(-1), paths.get(source));
    };
    const report = await verifyAudio({ ffmpegPath: 'unused-ffmpeg', renderedPath: 'final.mp4',
      baseAudioPath: 'original-base.wav', baseVolume: input.baseVolume, duration, workDir, runFfmpeg, onProgress,
      events: input.events.map((event) => ({ ...event, samples: undefined, filePath: `dry-${event.id}.wav` })) });
    assert.equal(report.passed, true, report.events.map((event) => event.message).join('\n'));
    assert.equal(calls.length, 4);
    assert.equal(progressCalls, 4);
    assert.equal(calls[0].args[calls[0].args.indexOf('-i') + 1], 'final.mp4');
    for (const { args } of calls) {
      assert.equal(args[args.indexOf('-ar') + 1], '12000');
      assert.equal(args[args.indexOf('-ac') + 1], '1');
      assert.equal(args[args.indexOf('-c:a') + 1], 'pcm_f32le');
      assert.equal(args.includes('pipe:1'), false);
    }
    assert.equal(await readFile(untouched, 'utf8'), 'renderer-owned sentinel');
    assert.equal((await readdir(workDir)).filter((file) => file.startsWith('audio-verification-')).length, 4);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('verifyAudio rejects non-finite and malformed WAV output and never reads a muted asset', async () => {
  const workDir = await mkdtemp(path.join(temporaryRoot, 'audio-verifier-test-'));
  try {
    let output = wave(new Float32Array(sampleRate), { nonFinite: true });
    const calls = [];
    const runFfmpeg = async (args) => {
      calls.push(args[args.indexOf('-i') + 1]);
      await writeFile(args.at(-1), output);
    };
    const options = { renderedPath: 'final.mp4', duration: 1, workDir, runFfmpeg,
      events: [{ id: 'muted', kind: 'sound', volume: 0, targetSeconds: 0.2, filePath: 'does-not-exist.wav' }] };
    await assert.rejects(verifyAudio(options), /non-finite PCM/);
    output = Buffer.from('not a wave');
    await assert.rejects(verifyAudio(options), /RIFF\/WAVE/);
    output = wave(new Float32Array(sampleRate), { extensible: true, integer: true });
    const report = await verifyAudio(options);
    assert.equal(report.passed, true);
    assert.match(report.summary, /No audible events to verify/);
    assert.deepEqual(calls, ['final.mp4', 'final.mp4', 'final.mp4']);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
