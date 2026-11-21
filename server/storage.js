import path from 'node:path';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DATA_DIR } from './config.js';
import { buildTimeline, defaultNarrationRegions, SCHEMA_VERSION } from '../shared/timeline.js';
import { parseSrt, probeMedia } from './media.js';

export const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
export const JOBS_DIR = path.join(DATA_DIR, 'jobs');
export const TEMP_DIR = path.join(DATA_DIR, 'tmp');
export const ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const FILE_PATTERN = /^[a-f0-9-]{36}\.(mp4|srt|wav|mp3|m4a|aac|ogg|flac|png)$/i;
const KINDS = new Set(['clip', 'subtitles', 'narration', 'sound', 'logo']);
const locks = new Map();
const extensions = {
  clip: ['.mp4'], subtitles: ['.srt'], logo: ['.png'],
  narration: ['.wav', '.mp3', '.m4a', '.aac', '.ogg', '.flac'],
  sound: ['.wav', '.mp3', '.m4a', '.aac', '.ogg', '.flac'],
};

export function fail(message, status = 400, details) {
  const error = new Error(message);
  error.status = status;
  if (details) error.details = details;
  return error;
}

export function checkId(id) {
  if (!ID_PATTERN.test(String(id))) throw fail('Invalid project, asset, or item ID.');
  return id;
}

export function projectDirectory(id) { return path.join(PROJECTS_DIR, checkId(id)); }
export function assetPath(project, assetOrId) {
  const asset = typeof assetOrId === 'string' ? project.assets.find((entry) => entry.id === assetOrId) : assetOrId;
  if (!asset || !FILE_PATTERN.test(asset.filename)) throw fail('Media asset was not found.', 404);
  return path.join(projectDirectory(project.id), 'assets', asset.filename);
}

export async function initializeStorage() {
  await Promise.all([PROJECTS_DIR, JOBS_DIR, TEMP_DIR].map((directory) => fs.mkdir(directory, { recursive: true })));
}

export async function writeJsonAtomic(filePath, value) {
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value, null, 2));
  try { await fs.rename(temporary, filePath); }
  catch (error) { await fs.rm(temporary, { force: true }); throw error; }
}

export function withProjectLock(id, operation) {
  checkId(id);
  const previous = locks.get(id) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  locks.set(id, next);
  next.finally(() => { if (locks.get(id) === next) locks.delete(id); }).catch(() => {});
  return next;
}

function array(value, label) {
  if (!Array.isArray(value) || value.length > 10000) throw fail(`${label} must be an array with at most 10,000 entries.`);
  return value;
}
function number(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw fail(`${label} must be a finite number.`);
  return value;
}
function itemId(value) { return checkId(value); }

export function editableFields(input, current) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('A project JSON object is required.');
  if (input.schemaVersion !== undefined && input.schemaVersion !== SCHEMA_VERSION) throw fail('Unsupported project JSON version.');
  const clips = array(input.clips ?? [], 'Clips').map((clip) => ({ id: itemId(clip.id), assetId: itemId(clip.assetId), inPoint: number(clip.inPoint, 'Clip start'), outPoint: number(clip.outPoint, 'Clip end') }));
  const subtitles = array(input.subtitles ?? [], 'Subtitles').map((subtitle) => ({
    id: itemId(subtitle.id), start: number(subtitle.start, 'Subtitle start'), end: number(subtitle.end, 'Subtitle end'),
    text: typeof subtitle.text === 'string' ? subtitle.text.slice(0, 10000) : '',
  }));
  const sounds = array(input.sounds ?? [], 'Sounds').map((sound) => ({
    id: itemId(sound.id), assetId: itemId(sound.assetId), clipId: sound.clipId ? itemId(sound.clipId) : null,
    offset: number(sound.offset, 'Sound offset'), volume: number(sound.volume, 'Sound volume'),
  }));
  const narration = input.narration ? {
    assetId: itemId(input.narration.assetId), volume: number(input.narration.volume, 'Narration volume'),
    regions: array(input.narration.regions ?? [], 'Narration regions').map((region) => ({
      subtitleId: itemId(region.subtitleId), sourceIn: number(region.sourceIn, 'Narration source start'),
      sourceOut: number(region.sourceOut, 'Narration source end'), enabled: Boolean(region.enabled),
    })),
  } : null;
  return {
    ...current, schemaVersion: SCHEMA_VERSION,
    name: typeof input.name === 'string' ? input.name.trim().slice(0, 120) || 'Untitled story' : current.name,
    clips, subtitles, sounds, narration,
    logo: input.logo ? { assetId: itemId(input.logo.assetId) } : null,
    settings: { originalVolume: number(input.settings?.originalVolume ?? 1, 'Original audio volume') },
    updatedAt: new Date().toISOString(),
  };
}

export async function saveProject(project) {
  const persisted = { ...project };
  delete persisted.timeline;
  delete persisted.importWarnings;
  persisted.assets = persisted.assets.map((asset) => { const result = { ...asset }; delete result.url; delete result.missing; return result; });
  await writeJsonAtomic(path.join(projectDirectory(project.id), 'project.json'), persisted);
  return projectView(persisted);
}

export async function projectView(project) {
  const assets = await Promise.all(project.assets.map(async (asset) => ({
    ...asset, url: `/api/projects/${project.id}/assets/${asset.id}`,
    missing: !await fs.access(assetPath(project, asset)).then(() => true, () => false),
  })));
  const result = { ...project, assets };
  result.timeline = buildTimeline(result);
  return result;
}

export async function createProject(name = 'Untitled story') {
  const id = randomUUID();
  await fs.mkdir(path.join(projectDirectory(id), 'assets'), { recursive: true });
  const now = new Date().toISOString();
  return saveProject({ schemaVersion: SCHEMA_VERSION, id, name: String(name).trim().slice(0, 120) || 'Untitled story', createdAt: now, updatedAt: now, assets: [], clips: [], subtitles: [], narration: null, sounds: [], logo: null, settings: { originalVolume: 1 } });
}

export async function getProject(id) {
  try { return projectView(JSON.parse(await fs.readFile(path.join(projectDirectory(id), 'project.json'), 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') throw fail('Project was not found.', 404); throw error; }
}

export async function listProjects() {
  const directories = await fs.readdir(PROJECTS_DIR, { withFileTypes: true });
  const projects = await Promise.all(directories.filter((entry) => entry.isDirectory() && ID_PATTERN.test(entry.name)).map(async (entry) => {
    try {
      const project = await getProject(entry.name);
      return { id: project.id, name: project.name, updatedAt: project.updatedAt, duration: project.timeline.duration, lastJobId: project.lastJobId ?? null };
    } catch { return null; }
  }));
  return projects.filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function updateProject(id, input) {
  return withProjectLock(id, async () => saveProject(editableFields(input, await getProject(id))));
}

function decodeSubtitle(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return Buffer.from(buffer.subarray(2)).swap16().toString('utf16le');
  return buffer.toString('utf8');
}

export async function addUploads(id, kind, files) {
  if (!KINDS.has(kind)) throw fail('Unknown upload type.');
  if (!files?.length) throw fail('Choose at least one file.');
  if (!['clip', 'sound'].includes(kind) && files.length !== 1) throw fail('Choose exactly one file for this upload type.');
  return withProjectLock(id, async () => {
    const project = await getProject(id);
    const prepared = [];
    // Inspect every file before changing the project, so a bad batch cannot partially append clips.
    for (const file of files) {
      const extension = path.extname(file.originalname).toLowerCase();
      if (!extensions[kind].includes(extension)) throw fail(`Invalid ${kind} file type: ${file.originalname}`);
      let metadata = {};
      let parsed;
      if (kind === 'subtitles') {
        if (file.size > 2 * 1024 * 1024) throw fail('Subtitle file is too large.');
        parsed = parseSrt(decodeSubtitle(await fs.readFile(file.path)));
      } else {
        metadata = await probeMedia(file.path);
        if (kind === 'clip' && (!metadata.hasVideo || metadata.duration <= 0)) throw fail(`${file.originalname} is not a valid video.`);
        if (['narration', 'sound'].includes(kind) && (!metadata.hasAudio || metadata.duration <= 0)) throw fail(`${file.originalname} is not valid audio.`);
        if (kind === 'logo') {
          const handle = await fs.open(file.path, 'r');
          const signature = Buffer.alloc(8);
          try { await handle.read(signature, 0, 8, 0); } finally { await handle.close(); }
          if (!signature.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || !metadata.hasVideo || metadata.width * metadata.height > 32000000) throw fail('Logo must be a valid PNG smaller than 32 megapixels.');
        }
      }
      const assetId = randomUUID();
      const { streams, format, ...summary } = metadata;
      prepared.push({ file, parsed, asset: { id: assetId, kind, originalName: file.originalname.slice(0, 255), filename: `${assetId}${extension}`, size: file.size, ...summary } });
    }
    const installed = [];
    try {
      for (const { file, asset, parsed } of prepared) {
        const destination = assetPath(project, asset);
        await fs.rename(file.path, destination);
        installed.push(destination);
        project.assets.push(asset);
        if (kind === 'clip') project.clips.push({ id: randomUUID(), assetId: asset.id, inPoint: 0, outPoint: asset.duration });
        if (kind === 'subtitles') {
          project.subtitles = parsed;
          if (project.narration) {
            const narrationAsset = project.assets.find((entry) => entry.id === project.narration.assetId);
            project.narration.regions = defaultNarrationRegions(parsed, narrationAsset.duration);
          }
        }
        if (kind === 'narration') project.narration = { assetId: asset.id, volume: 1, regions: defaultNarrationRegions(project.subtitles, asset.duration) };
        if (kind === 'logo') project.logo = { assetId: asset.id };
      }
      project.updatedAt = new Date().toISOString();
      return await saveProject(project);
    } catch (error) {
      await Promise.all(installed.map((filePath) => fs.rm(filePath, { force: true })));
      throw error;
    }
  });
}

export async function importProject(input) {
  if (!input || input.schemaVersion !== SCHEMA_VERSION) throw fail('Choose a Storycut project JSON (schemaVersion 1).');
  const id = ID_PATTERN.test(input.id) ? input.id : randomUUID();
  return withProjectLock(id, async () => {
    await fs.mkdir(path.join(projectDirectory(id), 'assets'), { recursive: true });
    let existing;
    try { existing = await getProject(id); } catch (error) { if (error.status !== 404) throw error; }
    const warnings = [];
    const assets = [];
    for (const entry of array(input.assets, 'Assets')) {
      checkId(entry.id);
      if (!KINDS.has(entry.kind) || !FILE_PATTERN.test(entry.filename) || !extensions[entry.kind].includes(path.extname(entry.filename).toLowerCase())) throw fail('The JSON contains an invalid media reference.');
      const known = existing?.assets.find((asset) => asset.id === entry.id && asset.filename === entry.filename && asset.kind === entry.kind);
      if (known && !known.missing) { assets.push(known); continue; }
      const asset = { id: entry.id, kind: entry.kind, filename: entry.filename, originalName: String(entry.originalName || entry.filename).slice(0, 255), duration: Number(entry.duration) || 0, width: Number(entry.width) || 0, height: Number(entry.height) || 0, hasAudio: Boolean(entry.hasAudio) };
      const filePath = assetPath({ id, assets: [] }, asset);
      if (await fs.access(filePath).then(() => true, () => false)) {
        if (asset.kind !== 'subtitles') { const { streams, format, ...summary } = await probeMedia(filePath); Object.assign(asset, summary); }
      } else warnings.push(`Missing media: ${asset.originalName}. Keep the data/projects folder with the project JSON.`);
      assets.push(asset);
    }
    if (new Set(assets.map((asset) => asset.id)).size !== assets.length) throw fail('The JSON contains duplicate media IDs.');
    const current = { id, name: 'Untitled story', createdAt: existing?.createdAt || new Date().toISOString(), assets, lastJobId: existing?.lastJobId || null };
    const project = await saveProject(editableFields(input, current));
    return { ...project, importWarnings: warnings };
  });
}

export async function validatedSnapshot(id) {
  const project = await getProject(id);
  const issues = [...project.timeline.errors];
  if (!project.clips.length) issues.push('Upload at least one MP4 clip.');
  if (!project.subtitles.length) issues.push('Upload an SRT subtitle file.');
  if (!project.narration) issues.push('Upload a narration file.');
  else if (!project.timeline.narration.length) issues.push('Map at least one narration source region to a subtitle.');
  const logo = project.assets.find((asset) => asset.id === project.logo?.assetId);
  if (!logo || logo.kind !== 'logo' || logo.missing) issues.push('Upload a PNG channel logo.');
  if (issues.length) throw fail('Project is not ready to render.', 400, issues);
  return project;
}
