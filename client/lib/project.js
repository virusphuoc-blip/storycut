import { buildTimeline } from '../../shared/timeline.js';

export { buildTimeline };
export const uid = () => crypto.randomUUID();
export const assetUrl = (project, asset) => asset && `/api/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(asset.id)}`;
export const assetFor = (project, id) => project.assets.find((asset) => asset.id === id);

export function withTimeline(project) {
  return { ...project, timeline: buildTimeline(project) };
}

// Only editable schema fields are sent back; computed clocks stay server-owned.
export function editableProject(project) {
  return {
    schemaVersion: 1,
    id: project.id,
    name: project.name,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    assets: project.assets,
    clips: project.clips,
    subtitles: project.subtitles,
    narration: project.narration,
    sounds: project.sounds,
    logo: project.logo,
    settings: project.settings,
    ...(project.lastJobId ? { lastJobId: project.lastJobId } : {}),
  };
}

export function timecode(value, decimals = 2) {
  if (!Number.isFinite(Number(value))) return '--:--';
  const scale = 10 ** decimals;
  const seconds = Math.round(Math.max(0, Number(value)) * scale) / scale;
  const minutes = Math.floor(seconds / 60);
  const remainder = (seconds % 60).toFixed(decimals).padStart(decimals ? decimals + 3 : 2, '0');
  return `${String(minutes).padStart(2, '0')}:${remainder}`;
}

export function renderIssues(project) {
  const issues = [...project.timeline.errors];
  if (!project.clips.length) issues.push('Add at least one MP4 clip.');
  if (!project.subtitles.length) issues.push('Import an SRT file or add subtitle rows.');
  if (!project.narration) issues.push('Upload a narration source and map it to your subtitles.');
  else if (!project.narration.regions.some((region) => region.enabled)) issues.push('Enable at least one narration region in Audio layers.');
  const logo = assetFor(project, project.logo?.assetId);
  if (!project.logo) issues.push('Upload a PNG logo in Branding.');
  else if (!logo || logo.kind !== 'logo' || logo.missing) issues.push('Replace the missing logo source in Branding.');
  return issues;
}

export function secondsLabel(value) {
  return `${Number(value || 0).toFixed(3).replace(/\.?0+$/, '') || '0'}s`;
}

export function describeAsset(asset) {
  if (!asset) return 'Source unavailable';
  return [
    asset.width && asset.height ? `${asset.width} x ${asset.height}` : null,
    Number.isFinite(asset.duration) ? `${timecode(asset.duration)} source` : null,
    asset.kind === 'clip' ? asset.hasAudio ? 'with audio' : 'silent video' : null,
    asset.missing ? 'media missing' : null,
  ].filter(Boolean).join(' / ') || asset.originalName;
}

export function moveItem(items, id, destination) {
  const from = items.findIndex((item) => item.id === id);
  if (from < 0 || destination < 0 || destination >= items.length || from === destination) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(destination, 0, item);
  return next;
}

export function anchorAtTime(timeline, time) {
  const clips = timeline.clips;
  if (!clips.length) return null;
  const clip = clips.find((item) => time >= item.start && time < item.start + item.duration)
    || (time < 0 ? clips[0] : clips[clips.length - 1]);
  return { clipId: clip.id, offset: Number((time - clip.start).toFixed(6)) };
}

// Existing source regions are never re-sliced when subtitle timing changes.
export function reconcileNarration(narration, subtitles, asset) {
  if (!narration) return null;
  const regions = subtitles.map((subtitle) => {
    const existing = narration.regions.find((region) => region.subtitleId === subtitle.id);
    if (existing) return existing;
    const sourceIn = Math.max(0, Math.min(Number(subtitle.start) || 0, asset?.duration || 0));
    const sourceOut = Math.max(sourceIn, Math.min(Number(subtitle.end) || 0, asset?.duration || 0));
    return { subtitleId: subtitle.id, sourceIn, sourceOut, enabled: false };
  });
  return { ...narration, regions };
}
