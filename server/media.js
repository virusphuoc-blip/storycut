import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { FFMPEG, FFPROBE } from './config.js';

export function runCommand(binary, args, { cwd, signal, input, timeout = 120000, maxBytes = 128 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], signal });
    const chunks = [];
    let length = 0;
    let stderr = '';
    let overflow = false;
    const timer = timeout ? setTimeout(() => child.kill(), timeout) : null;
    child.stdout.on('data', (chunk) => {
      length += chunk.length;
      if (length > maxBytes) { overflow = true; child.kill(); } else chunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-12000); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (overflow) reject(new Error('Media command exceeded its output limit.'));
      else if (code !== 0) reject(new Error(`${binary} exited with code ${code}: ${stderr}`));
      else resolve({ stdout: Buffer.concat(chunks), stderr });
    });
    if (input) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}

export async function probeMedia(filePath) {
  const result = await runCommand(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath], { maxBytes: 2 * 1024 * 1024 });
  const metadata = JSON.parse(result.stdout.toString());
  const video = metadata.streams?.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const audio = metadata.streams?.find((stream) => stream.codec_type === 'audio');
  const duration = Number(video?.duration || metadata.format?.duration || audio?.duration || 0);
  return {
    duration: Number.isFinite(duration) ? duration : 0,
    width: video?.width ?? 0, height: video?.height ?? 0,
    hasAudio: Boolean(audio), hasVideo: Boolean(video),
    timebase: video?.time_base ?? null,
    frameRate: video?.avg_frame_rate ?? video?.r_frame_rate ?? null,
    videoCodec: video?.codec_name ?? null, audioCodec: audio?.codec_name ?? null,
    channels: audio?.channels ?? 0, sampleRate: Number(audio?.sample_rate || 0),
    streams: metadata.streams ?? [], format: metadata.format ?? {},
  };
}

export function runFfmpeg(args, { cwd, duration = 0, onProgress, onLog, signal, input } = {}) {
  if (signal?.aborted) return Promise.reject(new Error('Render cancelled.'));
  return new Promise((resolve, reject) => {
    const command = ['-hide_banner', '-y', ...(input ? [] : ['-nostdin']), '-progress', 'pipe:1', '-nostats', ...args];
    onLog?.(`\nffmpeg ${command.map((arg) => /\s/.test(arg) ? JSON.stringify(arg) : arg).join(' ')}\n`);
    const child = spawn(FFMPEG, command, { cwd, windowsHide: true, signal, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let pending = '';
    let tail = '';
    child.stdout.on('data', (chunk) => {
      pending += chunk.toString();
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) {
        const [key, value] = line.split('=');
        const microseconds = Number(value);
        if (key === 'out_time_us' && duration > 0 && Number.isFinite(microseconds)) {
          onProgress?.(Math.min(1, Math.max(0, microseconds / 1000000 / duration)));
        }
      }
    });
    child.stderr.on('data', (chunk) => { const text = chunk.toString(); tail = (tail + text).slice(-12000); onLog?.(text); });
    child.on('error', (error) => reject(signal?.aborted ? new Error('Render cancelled.') : error));
    child.on('close', (code) => {
      if (signal?.aborted) reject(new Error('Render cancelled.'));
      else if (code !== 0) reject(new Error(`ffmpeg exited with code ${code}. ${tail}`));
      else { onProgress?.(1); resolve(); }
    });
    if (input) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}

function srtSeconds(value) {
  const match = value.trim().match(/^(\d+):(\d{2}):(\d{2})[,\.](\d{1,3})$/);
  if (!match || Number(match[2]) > 59 || Number(match[3]) > 59) throw new Error(`Invalid subtitle timestamp: ${value}`);
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4].padEnd(3, '0')) / 1000;
}

export function parseSrt(input) {
  const text = input.replace(/^\uFEFF/, '').replace(/\r/g, '').trim();
  if (!text) throw new Error('The subtitle file is empty.');
  return text.split(/\n[ \t]*\n/).map((block, index) => {
    const lines = block.split('\n');
    const timeIndex = lines.findIndex((line) => line.includes('-->'));
    if (timeIndex < 0) throw new Error(`Subtitle block ${index + 1} has no timestamp line.`);
    const times = lines[timeIndex].match(/^\s*(\d+:\d{2}:\d{2}[,\.]\d{1,3})\s*-->\s*(\d+:\d{2}:\d{2}[,\.]\d{1,3})/);
    if (!times) throw new Error(`Subtitle block ${index + 1} has invalid timestamps.`);
    const start = srtSeconds(times[1]);
    const end = srtSeconds(times[2]);
    const subtitleText = lines.slice(timeIndex + 1).join('\n').trim();
    if (end <= start || !subtitleText) throw new Error(`Subtitle block ${index + 1} has an empty line or invalid interval.`);
    return { id: randomUUID(), start, end, text: subtitleText };
  });
}

function assTime(seconds) {
  const centiseconds = Math.max(0, Math.round(Number(seconds) * 100));
  return `${Math.floor(centiseconds / 360000)}:${String(Math.floor(centiseconds / 6000) % 60).padStart(2, '0')}:${String(Math.floor(centiseconds / 100) % 60).padStart(2, '0')}.${String(centiseconds % 100).padStart(2, '0')}`;
}

export function subtitlesToAss(subtitles) {
  const header = `[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nScaledBorderAndShadow: yes\nWrapStyle: 0\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,DejaVu Sans,28,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,2,20,20,30,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  const lines = subtitles.map((subtitle) => {
    const text = subtitle.text.replace(/<[^>]*>/g, '').replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\r?\n/g, '\\N');
    return `Dialogue: 0,${assTime(subtitle.start)},${assTime(subtitle.end)},Default,,0,0,0,,${text}`;
  });
  return header + lines.join('\n') + '\n';
}
