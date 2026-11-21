import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

const require = createRequire(import.meta.url);
export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
export const OUTPUT_DIR = path.resolve(process.env.OUTPUT_DIR || path.join(ROOT, 'output'));
export const PORT = Number(process.env.PORT || 3001);
export const ENCODING_THREADS = Math.max(1, Math.min(availableParallelism(), 8));
export const PRESET = process.env.RENDER_PRESET || 'veryfast';
export const FONT_DIR = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
export const FONT_FILES = ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf'];

function binaryInfo(binary) {
  if (!binary) return { available: false, path: '', version: 'Not installed' };
  const result = spawnSync(binary, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return {
    available: !result.error && result.status === 0,
    path: binary,
    version: result.error?.message || (result.stdout || result.stderr || '').split(/\r?\n/)[0],
  };
}

function resolveBinary(environmentValue, command, fallback, sibling) {
  if (environmentValue) return binaryInfo(environmentValue);
  const installed = binaryInfo(command);
  if (installed.available) return installed;
  if (sibling && fs.existsSync(sibling)) {
    const nearby = binaryInfo(sibling);
    if (nearby.available) return nearby;
  }
  return binaryInfo(fallback);
}

export const ffmpegInfo = resolveBinary(process.env.FFMPEG_PATH, 'ffmpeg', ffmpegStatic);
const probeSibling = ffmpegInfo.path && path.isAbsolute(ffmpegInfo.path)
  ? path.join(path.dirname(ffmpegInfo.path), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe') : null;
export const ffprobeInfo = resolveBinary(process.env.FFPROBE_PATH, 'ffprobe', ffprobeStatic.path, probeSibling);
export const FFMPEG = ffmpegInfo.path;
export const FFPROBE = ffprobeInfo.path;

const filters = ffmpegInfo.available
  ? spawnSync(FFMPEG, ['-hide_banner', '-filters'], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).stdout || '' : '';
export const tools = {
  ffmpeg: { ...ffmpegInfo, libass: /\bsubtitles\s/.test(filters) },
  ffprobe: ffprobeInfo,
  font: { available: FONT_FILES.every((file) => fs.existsSync(path.join(FONT_DIR, file))), name: 'DejaVu Sans' },
};

export function assertTools() {
  if (!tools.ffmpeg.available) throw new Error('ffmpeg was not found. Run npm install or set FFMPEG_PATH to ffmpeg.exe.');
  if (!tools.ffprobe.available) throw new Error('ffprobe was not found. Run npm install or set FFPROBE_PATH to ffprobe.exe.');
  if (!tools.ffmpeg.libass) throw new Error('This ffmpeg build has no libass/subtitles filter. Use the bundled ffmpeg or a full build.');
  if (!tools.font.available) throw new Error('Bundled DejaVu Sans fonts are missing. Run npm install.');
}
