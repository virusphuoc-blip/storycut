import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createApp } from '../server/index.js';
import { FFMPEG, FONT_DIR, DATA_DIR, assertTools } from '../server/config.js';
import { runFfmpeg, runCommand, probeMedia } from '../server/media.js';
import { verifyAudio } from '../server/audio-verification.js';
import { getJob, jobEvents, stopJobs } from '../server/jobs.js';
import { writeJsonAtomic } from '../server/storage.js';

const materialDirectory = path.join(DATA_DIR, 'test-material');
let server;
let base;

async function request(url, options) {
  const response = await fetch(base + url, options);
  const result = await response.json();
  if (!response.ok) throw new Error(`${response.status}: ${result.error} ${result.details?.join(' ') || ''}`);
  return result;
}

async function upload(project, kind, filenames) {
  const form = new FormData();
  form.append('kind', kind);
  for (const filename of filenames) form.append('files', new Blob([await fs.readFile(path.join(materialDirectory, filename))]), filename);
  return request(`/api/projects/${project.id}/assets`, { method: 'POST', body: form });
}

async function generateMaterial() {
  await fs.mkdir(path.join(materialDirectory, 'fonts'), { recursive: true });
  await fs.copyFile(path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'), path.join(materialDirectory, 'fonts', 'DejaVuSans-Bold.ttf'));
  for (let index = 0; index < 3; index++) {
    console.log(`Generating test clip ${index + 1}/3 (5s, 1280x720, ${index % 2 ? '1/90000' : '1/12288'})`);
    await runFfmpeg([
      '-filter_threads', '2', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30:duration=5',
      ...(index === 1 ? ['-itsoffset', '0.4'] : []),
      '-f', 'lavfi', '-i', `sine=frequency=${[220, 330, 440][index]}:sample_rate=48000:duration=5`,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18',
      '-threads', '4', '-pix_fmt', 'yuv420p', '-r', '30', '-video_track_timescale', index % 2 ? '90000' : '12288',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-t', '5', `clip-${index + 1}.mp4`,
    ], { cwd: materialDirectory });
  }
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.5', '-af', 'volume=2,afade=t=in:d=0.01,afade=t=out:st=0.49:d=0.01', '-c:a', 'pcm_s16le', 'narration.wav'], { cwd: materialDirectory });
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=1400:sample_rate=48000:duration=0.35', '-af', 'volume=2,afade=t=in:d=0.01,afade=t=out:st=0.34:d=0.01', '-c:a', 'pcm_s16le', 'sound.wav'], { cwd: materialDirectory });
  await fs.writeFile(path.join(materialDirectory, 'subtitles.srt'), '1\n00:00:01,000 --> 00:00:03,000\nA little star begins a story.\n\n2\n00:00:06,000 --> 00:00:08,000\nListen for the friendly sound!\n\n3\n00:00:11,000 --> 00:00:13,000\nAnd everyone gets home safely.\n');
  const rgba = Buffer.alloc(260 * 100 * 4);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 260; x++) {
    const inside = x >= 8 && x < 252 && y >= 8 && y < 92;
    const offset = (y * 260 + x) * 4;
    rgba[offset] = 21; rgba[offset + 1] = 183; rgba[offset + 2] = 158; rgba[offset + 3] = inside ? 255 : 0;
  }
  await runFfmpeg([
    '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', '260x100', '-framerate', '1', '-i', 'pipe:0',
    '-vf', "drawtext=fontfile=fonts/DejaVuSans-Bold.ttf:text='SC':fontcolor=white:fontsize=50:x=(w-tw)/2:y=(h-th)/2",
    '-frames:v', '1', '-threads', '1', '-update', '1', 'logo.png',
  ], { cwd: materialDirectory, input: rgba });
}

async function waitForRender(jobId) {
  return new Promise((resolve, reject) => {
    let lastStage = '';
    let lastProgress = 0;
    const timeout = setTimeout(() => { clean(); reject(new Error('Test render exceeded 15 minutes.')); }, 15 * 60 * 1000);
    const clean = () => { clearTimeout(timeout); jobEvents.off('update', listener); };
    const listener = (job) => {
      if (job.id !== jobId) return;
      if (!Number.isFinite(job.progress) || job.progress < lastProgress || job.progress > 100) {
        clean(); reject(new Error(`Invalid render progress: ${job.progress} (previous ${lastProgress})`)); return;
      }
      lastProgress = job.progress;
      if (job.stage !== lastStage) { console.log(`${job.progress.toFixed(1)}% ${job.stage}: ${job.message}`); lastStage = job.stage; }
      if (['completed', 'failed', 'cancelled'].includes(job.status)) {
        clean();
        if (job.status === 'completed') resolve(job); else reject(new Error(`${job.message}\nLog: ${job.logUrl}`));
      }
    };
    jobEvents.on('update', listener);
    getJob(jobId).then(listener, (error) => { clean(); reject(error); });
  });
}

async function frame(filePath, time) {
  const result = await runCommand(FFMPEG, ['-v', 'error', '-ss', String(time), '-i', filePath, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  assert.equal(result.stdout.length, 1920 * 1080 * 3);
  return result.stdout;
}

function subtitlePixels(actual, clean) {
  let white = 0;
  let outline = 0;
  for (let y = 950; y < 1056; y++) for (let x = 150; x < 1770; x++) {
    const offset = (y * 1920 + x) * 3;
    const a = [actual[offset], actual[offset + 1], actual[offset + 2]];
    const b = [clean[offset], clean[offset + 1], clean[offset + 2]];
    const difference = Math.max(...a.map((value, index) => Math.abs(value - b[index])));
    if (difference > 60 && Math.min(...a) > 200) white++;
    if (difference > 60 && Math.max(...a) < 60 && Math.max(...b) > 90) outline++;
  }
  return { white, outline };
}

function toneAmplitude(samples, sampleRate, frequency, start, duration) {
  const first = Math.max(0, Math.round(start * sampleRate));
  const end = Math.min(samples.length, first + Math.round(duration * sampleRate));
  let real = 0;
  let imaginary = 0;
  for (let index = first; index < end; index++) {
    const angle = 2 * Math.PI * frequency * index / sampleRate;
    real += samples[index] * Math.cos(angle); imaginary += samples[index] * Math.sin(angle);
  }
  return 2 * Math.hypot(real, imaginary) / (end - first);
}

async function verifyFramesAndSounds(job) {
  const full = await getJob(job.id);
  const outputPath = path.join(full.outputDirectory, full.outputs['1080p'].filename);
  const baselinePath = path.join(full.workDirectory, 'concatenated.mov');
  const visibility = [];
  for (const time of [2, 7, 12]) {
    const [actual, clean] = await Promise.all([frame(outputPath, time), frame(baselinePath, time)]);
    const counts = subtitlePixels(actual, clean);
    assert.ok(counts.white > 80, `Subtitle white glyphs not visible at ${time}s: ${JSON.stringify(counts)}`);
    assert.ok(counts.outline > 25, `Subtitle outline not visible at ${time}s: ${JSON.stringify(counts)}`);
    visibility.push({ time, ...counts });
    const logoOffset = (40 * 1920 + 45) * 3;
    const color = [...actual.subarray(logoOffset, logoOffset + 3)];
    assert.ok(color.every((value, index) => Math.abs(value - [21, 183, 158][index]) < 35), `Top-left logo color is incorrect: ${color}`);
  }
  const [outside, baseline] = await Promise.all([frame(outputPath, 0.5), frame(baselinePath, 0.5)]);
  assert.ok(subtitlePixels(outside, baseline).white < 80, 'Subtitle is visible before its first timestamp.');
  const log = await fs.readFile(path.join(full.workDirectory, 'render.log'), 'utf8');
  assert.match(log, /fontselect:.*DejaVu/);

  const pcm = await runCommand(FFMPEG, ['-v', 'error', '-i', outputPath, '-vn', '-ac', '1', '-ar', '12000', '-f', 'f32le', 'pipe:1']);
  const samples = new Float32Array(pcm.stdout.length / 4);
  for (let index = 0; index < samples.length; index++) samples[index] = pcm.stdout.readFloatLE(index * 4);
  const audible = [];
  for (const [kind, frequency, target] of [['narration', 880, 1], ['sound effect', 1400, 6]]) {
    const during = toneAmplitude(samples, 12000, frequency, target + 0.06, 0.18);
    const before = toneAmplitude(samples, 12000, frequency, target - 0.25, 0.18);
    assert.ok(during > 0.06 && before < 0.025, `${kind} is not audible at the expected time: during=${during}, before=${before}`);
    let onset = null;
    for (let time = target - 0.15; time < target + 0.15; time += 0.005) {
      if (toneAmplitude(samples, 12000, frequency, time, 0.025) > 0.045) { onset = time; break; }
    }
    assert.ok(onset !== null && Math.abs(onset - target) <= 0.1, `${kind} measured onset ${onset} differs from ${target}s.`);
    audible.push({ kind, frequency, target, measuredOnset: onset, amplitude: during });
  }
  for (const [index, frequency] of [220, 330, 440].entries()) {
    assert.ok(toneAmplitude(samples, 12000, frequency, index * 5 + 0.6, 0.2) > 0.04, `Clip ${index + 1}'s original audio was lost.`);
  }
  assert.ok(toneAmplitude(samples, 12000, 330, 5.1, 0.15) < 0.02, 'The second clip lost its intentional 0.4s source-audio delay.');
  return { subtitles: visibility, logo: 'Visible at (20,20), scaled to 130px with transparent border', audible, originalAudioOffsetPreserved: 0.4 };
}

async function verifyRejectedShift(job, project) {
  const full = await getJob(job.id);
  const workDir = path.join(materialDirectory, 'bad-sync-check');
  await fs.mkdir(workDir, { recursive: true });
  const baseAudioPath = path.join(full.workDirectory, 'original-audio.wav');
  const events = [
    { ...project.timeline.narration[0], label: 'Narration', kind: 'narration', filePath: path.join(full.workDirectory, 'event-000.wav'), targetSeconds: 1 },
    { ...project.timeline.sounds[0], label: 'Deliberately late sound', kind: 'sound', filePath: path.join(full.workDirectory, 'event-001.wav'), targetSeconds: 6 },
  ];
  const faulty = path.join(workDir, 'deliberately-late.mp4');
  // Keep the finished video, but intentionally encode the SFX 250 ms too late.
  await runFfmpeg([
    '-filter_complex_threads', '2', '-i', path.join(full.outputDirectory, full.outputs['1080p'].filename),
    '-i', baseAudioPath, '-i', events[0].filePath, '-i', events[1].filePath,
    '-filter_complex', `[1:a]volume=${project.settings.originalVolume}[base];[2:a]volume=${events[0].volume},adelay=48000S:all=1[voice];[3:a]volume=${events[1].volume},adelay=300000S:all=1[late];[base][voice][late]amix=inputs=3:duration=first:normalize=0,alimiter=limit=0.97:attack=5:release=50:level=false:latency=true[audio]`,
    '-map', '0:v:0', '-map', '[audio]', '-c:v', 'copy', '-video_track_timescale', '90000',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-t', '15', '-movflags', '+faststart', faulty,
  ], { cwd: workDir, duration: 15 });
  const report = await verifyAudio({ ffmpegPath: FFMPEG, renderedPath: faulty, baseAudioPath,
    baseVolume: project.settings.originalVolume, events, duration: 15, workDir, runFfmpeg });
  assert.equal(report.passed, false, 'An encoded SFX 250 ms late must be rejected.');
  assert.equal(report.events[0].passed, true);
  const late = report.events.find((event) => event.kind === 'sound');
  assert.equal(late.passed, false);
  assert.ok(Math.abs(late.deviationSeconds - 0.25) < 0.003, `Wrong measured late offset: ${late.deviationSeconds}`);
  assert.ok(Math.abs(late.peakDeviationSeconds) > 0.1);
  await writeJsonAtomic(path.join(workDir, 'rejected-sync-report.json'), report);
  console.log(`PASS: deliberately faulty AAC output rejected (${late.deviationSeconds.toFixed(6)}s late).`);
  return { rejected: true, intentionalShiftSeconds: 0.25, measuredDeviationSeconds: late.deviationSeconds, explanation: late.message };
}

try {
  assertTools();
  console.log('Full ffmpeg/API smoke test: generating media, uploading, JSON round trip, both exports, and decoded-audio/visual checks.');
  await generateMaterial();
  const app = await createApp();
  server = await new Promise((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  base = `http://127.0.0.1:${server.address().port}`;
  let project = await request('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Verified 15-second test' }) });
  project = await upload(project, 'clip', ['clip-1.mp4', 'clip-2.mp4', 'clip-3.mp4']);
  project = await upload(project, 'subtitles', ['subtitles.srt']);
  project = await upload(project, 'narration', ['narration.wav']);
  project = await upload(project, 'sound', ['sound.wav']);
  project = await upload(project, 'logo', ['logo.png']);
  project.sounds = [{ id: crypto.randomUUID(), assetId: project.assets.find((asset) => asset.kind === 'sound').id, clipId: project.clips[1].id, offset: 1, volume: 1 }];
  project = await request(`/api/projects/${project.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project) });
  assert.equal(project.timeline.duration, 15);
  assert.equal(project.timeline.totalFrames, 450);
  assert.equal(project.timeline.sounds[0].targetTime, 6);
  assert.equal(project.timeline.narration[0].targetTime, 1);
  assert.deepEqual(project.timeline.errors, []);
  const originalTimebases = project.assets.filter((asset) => asset.kind === 'clip').map((asset) => asset.timebase);
  assert.ok(originalTimebases.includes('1/12288') && originalTimebases.includes('1/90000'));
  const exported = await fetch(`${base}/api/projects/${project.id}/export`);
  const exportedJson = await exported.text();
  await fs.writeFile(path.join(materialDirectory, 'test-project.json'), exportedJson);
  const form = new FormData();
  form.append('file', new Blob([exportedJson], { type: 'application/json' }), 'test-project.json');
  project = await request('/api/projects/import', { method: 'POST', body: form });
  assert.equal(project.timeline.duration, 15);
  assert.equal(project.importWarnings.length, 0);
  const { jobId } = await request(`/api/projects/${project.id}/render`, { method: 'POST' });
  const job = await waitForRender(jobId);
  assert.equal(job.progress, 100);
  assert.equal(job.verification.passed, true);
  assert.equal(job.verification.events.filter((event) => event.kind === 'sound').length, 1);
  assert.equal(job.verification.events.filter((event) => event.kind === 'narration').length, 1);
  for (const event of job.verification.events) {
    assert.ok(Math.abs(event.deviationSeconds) <= 0.1);
    assert.ok(Math.abs(event.peakDeviationSeconds) <= 0.1);
  }
  for (const resolution of ['1080p', '720p']) {
    assert.equal(job.verification.copies[resolution].passed, true);
    const download = await fetch(base + job.outputs[resolution].url);
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /attachment/);
    const saved = path.join(materialDirectory, `download-${resolution}.mp4`);
    await fs.writeFile(saved, Buffer.from(await download.arrayBuffer()));
    const metadata = await probeMedia(saved);
    assert.equal(metadata.width, resolution === '1080p' ? 1920 : 1280);
    assert.equal(metadata.height, resolution === '1080p' ? 1080 : 720);
    assert.ok(Math.abs(metadata.duration - 15) <= 0.04);
    assert.equal(metadata.timebase, '1/90000');
  }
  const visualAndAudio = await verifyFramesAndSounds(job);
  const badSyncCheck = await verifyRejectedShift(job, project);
  const report = { passed: true, checkedAt: new Date().toISOString(), projectId: project.id, jobId, originalTimebases, duration: 15, frames: 450, outputs: job.outputs, verification: job.verification, ...visualAndAudio, badSyncCheck };
  await writeJsonAtomic(path.join(materialDirectory, 'test-report.json'), report);
  console.log(JSON.stringify(report, null, 2));
  console.log(`PASS: 15.000s, 450 frames, 1920x1080 + 1280x720, three visible subtitles, top-left logo, original audio, and both beeps synchronized.\nReport: ${path.join(materialDirectory, 'test-report.json')}`);
} catch (error) {
  console.error(`SMOKE TEST FAILED: ${error.stack}`);
  process.exitCode = 1;
} finally {
  await stopJobs();
  if (server) await new Promise((resolve) => server.close(resolve));
}
