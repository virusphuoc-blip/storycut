import path from 'node:path';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { FFMPEG, FONT_DIR, FONT_FILES, ENCODING_THREADS, PRESET, OUTPUT_DIR } from './config.js';
import { assetPath } from './storage.js';
import { runFfmpeg, probeMedia, subtitlesToAss } from './media.js';
import { verifyAudio } from './audio-verification.js';

const decimal = (number) => Number(number).toFixed(9);
export const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'story';

export async function validateOutput(filePath, width, height, timeline) {
  const media = await probeMedia(filePath);
  const video = media.streams.find((stream) => stream.codec_type === 'video');
  const [numerator, denominator] = String(media.frameRate).split('/').map(Number);
  const problems = [];
  if (media.width !== width || media.height !== height) problems.push(`Expected ${width}x${height}, got ${media.width}x${media.height}.`);
  if (Math.abs(numerator / denominator - 30) > 0.001) problems.push('Video frame rate is not 30 fps.');
  if (media.timebase !== '1/90000') problems.push(`Video timebase is ${media.timebase}, not 1/90000.`);
  if (Math.abs(Number(video?.duration || media.duration) - timeline.duration) > 0.04) problems.push('Video duration differs from the timeline by more than one frame.');
  if (video?.nb_frames && Number(video.nb_frames) !== timeline.totalFrames) problems.push(`Expected ${timeline.totalFrames} frames, got ${video.nb_frames}.`);
  if (media.videoCodec !== 'h264' || media.audioCodec !== 'aac' || media.channels !== 2 || media.sampleRate !== 48000) problems.push('Output must be H.264 with 48 kHz stereo AAC.');
  if (problems.length) throw new Error(`Output validation failed: ${problems.join(' ')}`);
  return { width, height, duration: Number(video?.duration || media.duration), frames: Number(video?.nb_frames || timeline.totalFrames), fps: 30, timebase: media.timebase, videoCodec: media.videoCodec, audioCodec: media.audioCodec };
}

export async function renderProject({ id, workDirectory, signal, update }) {
  // Every stage reads this immutable snapshot, never the live editor project.
  const project = JSON.parse(await fs.readFile(path.join(workDirectory, 'timeline.json'), 'utf8'));
  const timeline = project.timeline;
  const totalSamples = timeline.totalFrames * (48000 / 30);
  const log = createWriteStream(path.join(workDirectory, 'render.log'), { flags: 'a' });
  const onLog = (message) => log.write(message);
  const execute = (args, options = {}) => runFfmpeg(args, { cwd: workDirectory, signal, onLog, ...options });
  const stage = (progress, name, message) => update({ progress, stage: name, message });
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  let normalizedFrames = 0;

  try {
    onLog(`Project: ${project.name}\nTimeline: ${timeline.totalFrames} frames, ${timeline.duration}s; 30 fps / 48000 Hz.\n`);
    for (let index = 0; index < timeline.clips.length; index++) {
      const clip = timeline.clips[index];
      const asset = assets.get(clip.assetId);
      const filename = `clip-${String(index).padStart(3, '0')}.mov`;
      stage(normalizedFrames / timeline.totalFrames * 45, 'Normalize clips', `Clip ${index + 1}/${timeline.clips.length}: ${asset.timebase || 'unknown timebase'} -> 1/90000`);
      const inputs = ['-i', assetPath(project, asset)];
      if (!asset.hasAudio) inputs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
      const videoFilter = `trim=start=${decimal(clip.inPoint)}:end=${decimal(clip.outPoint)},setpts=PTS-STARTPTS,fps=30:round=near,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${clip.durationFrames},setpts=N/(30*TB),format=yuv420p`;
      const audioTrim = asset.hasAudio ? `atrim=start=${decimal(clip.inPoint)}:end=${decimal(clip.outPoint)},` : '';
      // Pad the original timestamp gap before trimming/rebasing, preserving delayed source audio.
      const audioFilter = `aresample=48000:async=0:first_pts=0,${audioTrim}asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad,atrim=end_sample=${clip.durationFrames * 1600},asetpts=N/SR/TB`;
      await execute([
        '-filter_threads', '2', ...inputs,
        '-map', '0:v:0', '-map', asset.hasAudio ? '0:a:0' : '1:a:0',
        '-vf', videoFilter, '-af', audioFilter,
        '-c:v', 'libx264', '-preset', PRESET, '-crf', '20', '-threads', String(ENCODING_THREADS),
        '-pix_fmt', 'yuv420p', '-r', '30', '-video_track_timescale', '90000',
        '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', '-t', decimal(clip.duration), filename,
      ], { duration: clip.duration, onProgress: (fraction) => stage((normalizedFrames + clip.durationFrames * fraction) / timeline.totalFrames * 45, 'Normalize clips', `Normalizing clip ${index + 1}/${timeline.clips.length}`) });
      const normalized = await probeMedia(path.join(workDirectory, filename));
      const video = normalized.streams.find((stream) => stream.codec_type === 'video');
      if (normalized.timebase !== '1/90000' || Number(video?.nb_frames) !== clip.durationFrames) throw new Error(`Normalized clip ${index + 1} has incorrect timebase or frame count.`);
      normalizedFrames += clip.durationFrames;
    }

    stage(45, 'Concatenate', 'Joining frame-aligned video and lossless original audio');
    const concatList = timeline.clips.map((clip, index) => `file 'clip-${String(index).padStart(3, '0')}.mov'\nduration ${decimal(clip.duration)}`).join('\n') + '\n';
    await fs.writeFile(path.join(workDirectory, 'concat.txt'), concatList);
    await execute(['-f', 'concat', '-safe', '0', '-i', 'concat.txt', '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-video_track_timescale', '90000', '-t', decimal(timeline.duration), 'concatenated.mov'], { duration: timeline.duration, onProgress: (fraction) => stage(45 + fraction * 3, 'Concatenate', 'Joining clips in timeline order') });
    await execute(['-i', 'concatenated.mov', '-vn', '-af', `aresample=48000:async=0:first_pts=0,apad,atrim=end_sample=${totalSamples},asetpts=N/SR/TB`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_f32le', 'original-audio.wav'], { duration: timeline.duration });

    stage(49, 'Prepare audio', 'Preparing independent narration and sound-effect references');
    const events = [
      ...timeline.narration.map((event, index) => ({ ...event, kind: 'narration', label: `Narration ${project.subtitles.findIndex((subtitle) => subtitle.id === event.subtitleId) + 1}`, index })),
      ...timeline.sounds.map((event, index) => ({ ...event, kind: 'sound', label: `${assets.get(event.assetId).originalName} (${index + 1})` })),
    ];
    for (let index = 0; index < events.length; index++) {
      const event = events[index];
      const filename = `event-${String(index).padStart(3, '0')}.wav`;
      const samples = Math.max(1, Math.round(event.duration * 48000));
      await execute([
        '-i', assetPath(project, event.assetId), '-vn',
        '-af', `atrim=start=${decimal(event.sourceIn)}:end=${decimal(event.sourceOut)},asetpts=PTS-STARTPTS,aresample=48000:async=0:first_pts=0,aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=end_sample=${samples},asetpts=N/SR/TB`,
        '-ar', '48000', '-ac', '2', '-c:a', 'pcm_f32le', filename,
      ], { duration: event.duration });
      event.filename = filename;
      event.filePath = path.join(workDirectory, filename);
      event.targetSeconds = event.targetTime;
      stage(49 + (index + 1) / events.length * 8, 'Prepare audio', `Reference ${index + 1}/${events.length}: ${event.label}`);
    }

    await fs.mkdir(path.join(workDirectory, 'fonts'), { recursive: true });
    await Promise.all(FONT_FILES.map((file) => fs.copyFile(path.join(FONT_DIR, file), path.join(workDirectory, 'fonts', file))));
    await fs.writeFile(path.join(workDirectory, 'subtitles.ass'), subtitlesToAss(project.subtitles));
    await fs.copyFile(assetPath(project, project.logo.assetId), path.join(workDirectory, 'logo.png'));

    // Small batches avoid a huge Windows command line and many simultaneous decoders.
    const batchSize = 8;
    const batchCount = Math.max(1, Math.ceil(events.length / batchSize));
    let previousMix = 'original-audio.wav';
    for (let batch = 0; batch < batchCount; batch++) {
      const group = events.slice(batch * batchSize, (batch + 1) * batchSize);
      const gain = batch === 0 ? project.settings.originalVolume : 1;
      const inputs = ['-i', previousMix, ...group.flatMap((event) => ['-i', event.filename])];
      const filters = [`[0:a]volume=${gain}[base]`];
      group.forEach((event, index) => filters.push(`[${index + 1}:a]volume=${event.volume},adelay=${event.targetSample}S:all=1[e${index}]`));
      const labels = `[base]${group.map((_, index) => `[e${index}]`).join('')}`;
      filters.push(`${labels}amix=inputs=${group.length + 1}:duration=first:dropout_transition=0:normalize=0,atrim=end_sample=${totalSamples},asetpts=N/SR/TB[mix]`);
      const filterFile = `mix-${batch}.ffgraph`;
      await fs.writeFile(path.join(workDirectory, filterFile), filters.join(';\n'));
      const output = `mix-${batch}.wav`;
      await execute(['-filter_complex_threads', '2', ...inputs, '-filter_complex_script', filterFile, '-map', '[mix]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_f32le', output], { duration: timeline.duration, onProgress: (fraction) => stage(57 + (batch + fraction) / batchCount * 6, 'Mix audio', `Sample-accurate audio mix ${batch + 1}/${batchCount}`) });
      previousMix = output;
    }
    await execute(['-i', previousMix, '-af', `alimiter=limit=0.97:attack=5:release=50:level=false:latency=true,apad,atrim=end_sample=${totalSamples},asetpts=N/SR/TB`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_f32le', 'mixed-audio.wav'], { duration: timeline.duration });

    stage(64, 'Render 1080p', 'Burning DejaVu Sans subtitles, adding logo, and encoding AAC 128k');
    const videoFilters = '[0:v]subtitles=filename=subtitles.ass:fontsdir=fonts[captioned];[1:v]scale=130:-1[logo];[captioned][logo]overlay=20:20:format=auto,format=yuv420p[video]';
    await fs.writeFile(path.join(workDirectory, 'video.ffgraph'), videoFilters);
    await execute([
      '-filter_complex_threads', '2', '-i', 'concatenated.mov', '-i', 'logo.png', '-i', 'mixed-audio.wav',
      '-filter_complex_script', 'video.ffgraph', '-map', '[video]', '-map', '2:a:0',
      '-c:v', 'libx264', '-preset', PRESET, '-crf', '20', '-threads', String(ENCODING_THREADS),
      '-pix_fmt', 'yuv420p', '-r', '30', '-video_track_timescale', '90000',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
      '-t', decimal(timeline.duration), '-movflags', '+faststart', '1080p.pending.mp4',
    ], { duration: timeline.duration, onProgress: (fraction) => stage(64 + fraction * 23, 'Render 1080p', 'Encoding 1920x1080 H.264 / CRF 20') });
    const fullPath = path.join(workDirectory, '1080p.pending.mp4');
    const fullMetadata = await validateOutput(fullPath, 1920, 1080, timeline);

    stage(87, 'Render 720p', 'Creating the 1280x720 copy with the same AAC audio');
    await execute([
      '-filter_threads', '2', '-i', '1080p.pending.mp4', '-map', '0:v:0', '-map', '0:a:0',
      '-vf', 'scale=1280:720', '-c:v', 'libx264', '-preset', PRESET, '-crf', '20', '-threads', String(ENCODING_THREADS),
      '-pix_fmt', 'yuv420p', '-r', '30', '-video_track_timescale', '90000', '-c:a', 'copy',
      '-t', decimal(timeline.duration), '-movflags', '+faststart', '720p.pending.mp4',
    ], { duration: timeline.duration, onProgress: (fraction) => stage(87 + fraction * 8, 'Render 720p', 'Encoding the 720p copy') });
    const smallPath = path.join(workDirectory, '720p.pending.mp4');
    const smallMetadata = await validateOutput(smallPath, 1280, 720, timeline);

    const verifications = {};
    for (const [index, [resolution, filePath]] of [['1080p', fullPath], ['720p', smallPath]].entries()) {
      stage(95 + index * 2, 'Verify audio sync', `Checking decoded ${resolution} audio against independent source sounds (+/- 0.1s)`);
      const verifyDirectory = path.join(workDirectory, `verify-${resolution}`);
      await fs.mkdir(verifyDirectory, { recursive: true });
      verifications[resolution] = await verifyAudio({
        ffmpegPath: FFMPEG, renderedPath: filePath,
        baseAudioPath: path.join(workDirectory, 'original-audio.wav'), baseVolume: project.settings.originalVolume,
        events, duration: timeline.duration, workDir: verifyDirectory,
        runFfmpeg: (args, options = {}) => execute(args, { ...options, signal, onLog }),
        onProgress: (fraction) => stage(95 + index * 2 + Number(fraction || 0) * 2, 'Verify audio sync', `Analyzing ${resolution} narration and sound peaks`),
      });
    }
    const verification = {
      ...verifications['1080p'], passed: Object.values(verifications).every((result) => result.passed),
      copies: verifications,
      summary: Object.values(verifications).every((result) => result.passed)
        ? `1080p and 720p audio passed: ${verifications['1080p'].summary}`
        : `Audio timing verification failed. ${Object.entries(verifications).filter(([, result]) => !result.passed).map(([resolution, result]) => `${resolution}: ${result.summary}`).join(' ')}`,
    };
    update({ verification });
    onLog(`\nVerification:\n${JSON.stringify(verification, null, 2)}\n`);
    if (!verification.passed) throw new Error(verification.summary);

    const outputDirectory = path.join(OUTPUT_DIR, `${slug(project.name)}-${id}`);
    await fs.mkdir(outputDirectory, { recursive: true });
    const fullName = `${slug(project.name)}-1080p.mp4`;
    const smallName = `${slug(project.name)}-720p.mp4`;
    // Publish downloads only after both copies pass verification.
    await fs.rename(fullPath, path.join(outputDirectory, fullName));
    await fs.rename(smallPath, path.join(outputDirectory, smallName));
    return {
      verification, outputDirectory,
      outputs: {
        '1080p': { ...fullMetadata, filename: fullName, url: `/api/jobs/${id}/download/1080p` },
        '720p': { ...smallMetadata, filename: smallName, url: `/api/jobs/${id}/download/720p` },
      },
    };
  } finally {
    await new Promise((resolve) => log.end(resolve));
  }
}
