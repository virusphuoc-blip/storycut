export const FPS = 30;
export const SAMPLE_RATE = 48000;
export const SCHEMA_VERSION = 1;

const list = (value) => Array.isArray(value) ? value : [];
const finite = (value) => value !== '' && value !== null && Number.isFinite(Number(value));
const numeric = (value, fallback = 0) => finite(value) ? Number(value) : fallback;

// Integer video frames and audio samples are the only clocks used by the renderer.
export function buildTimeline(project = {}) {
  const errors = [];
  const warnings = [];
  const assets = new Map(list(project.assets).map((asset) => [asset.id, asset]));
  const clips = [];
  let totalFrames = 0;
  const clipIds = new Set();

  list(project.clips).forEach((clip, index) => {
    const asset = assets.get(clip.assetId);
    const label = `Clip ${index + 1}`;
    if (!asset || asset.kind !== 'clip') errors.push(`${label}: source video is missing.`);
    if (asset?.missing) errors.push(`${label}: re-upload the missing source video.`);
    if (clipIds.has(clip.id)) errors.push(`${label}: duplicate clip ID.`);
    clipIds.add(clip.id);
    const inPoint = numeric(clip.inPoint);
    const outPoint = numeric(clip.outPoint, asset?.duration ?? 0);
    if (!finite(clip.inPoint) || !finite(clip.outPoint) || inPoint < 0 || outPoint <= inPoint) {
      errors.push(`${label}: trim end must be after trim start, with a nonnegative start.`);
    }
    if (asset && outPoint > numeric(asset.duration) + 0.025) errors.push(`${label}: trim exceeds source duration.`);
    const durationFrames = Math.max(0, Math.round((outPoint - inPoint) * FPS));
    if (durationFrames < 1) errors.push(`${label}: at least one video frame is required.`);
    clips.push({
      ...clip, inPoint, outPoint,
      start: totalFrames / FPS, startFrame: totalFrames,
      duration: durationFrames / FPS, durationFrames,
    });
    totalFrames += durationFrames;
  });

  const duration = totalFrames / FPS;
  const clipsById = new Map(clips.map((clip) => [clip.id, clip]));
  const subtitles = list(project.subtitles);
  const subtitlesById = new Map(subtitles.map((subtitle) => [subtitle.id, subtitle]));
  if (subtitlesById.size !== subtitles.length) errors.push('Subtitle IDs must be unique.');
  subtitles.forEach((subtitle, index) => {
    const start = numeric(subtitle.start);
    const end = numeric(subtitle.end);
    if (!finite(subtitle.start) || !finite(subtitle.end) || start < 0 || end <= start) {
      errors.push(`Subtitle ${index + 1}: end must be after start.`);
    }
    if (end > duration + 0.001 && clips.length) errors.push(`Subtitle ${index + 1}: extends beyond the video timeline.`);
    if (typeof subtitle.text !== 'string' || !subtitle.text.trim()) errors.push(`Subtitle ${index + 1}: text is empty.`);
  });

  function volume(value, label) {
    if (!finite(value) || Number(value) < 0 || Number(value) > 2) errors.push(`${label}: volume must be between 0 and 2.`);
    return numeric(value, 1);
  }

  const sounds = list(project.sounds).map((sound, index) => {
    const label = `Sound ${index + 1}`;
    const asset = assets.get(sound.assetId);
    const clip = clipsById.get(sound.clipId);
    const offset = numeric(sound.offset);
    if (!asset || asset.kind !== 'sound' || asset.missing) errors.push(`${label}: source audio is missing.`);
    if (!clip) errors.push(`${label}: choose an existing clip anchor.`);
    if (!finite(sound.offset) || offset < 0 || (clip && offset > clip.duration + 0.001)) {
      errors.push(`${label}: offset must be within its anchor clip.`);
    }
    const targetSample = (clip?.startFrame ?? 0) * (SAMPLE_RATE / FPS) + Math.round(offset * SAMPLE_RATE);
    const targetTime = targetSample / SAMPLE_RATE;
    const sourceDuration = numeric(asset?.duration);
    if (clips.length && targetTime >= duration) errors.push(`${label}: starts at or after the video ends.`);
    if (sourceDuration > duration - targetTime + 0.001 && clips.length) warnings.push(`${label}: tail will be trimmed at the end of the film.`);
    return {
      ...sound, offset, volume: volume(sound.volume, label),
      targetSample, targetTime, sourceIn: 0, sourceOut: sourceDuration,
      duration: Math.max(0, Math.min(sourceDuration, duration - targetTime)),
    };
  });
  if (new Set(sounds.map((sound) => sound.id)).size !== sounds.length) errors.push('Sound placement IDs must be unique.');

  const narration = [];
  if (project.narration) {
    const asset = assets.get(project.narration.assetId);
    if (!asset || asset.kind !== 'narration' || asset.missing) errors.push('Narration: source audio is missing.');
    const gain = volume(project.narration.volume, 'Narration');
    const used = new Set();
    list(project.narration.regions).forEach((region) => {
      if (!region.enabled) return;
      const subtitle = subtitlesById.get(region.subtitleId);
      const label = `Narration ${subtitles.indexOf(subtitle) + 1}`;
      if (!subtitle) { errors.push('Narration: a mapped subtitle no longer exists.'); return; }
      if (used.has(region.subtitleId)) errors.push(`${label}: duplicate source region.`);
      used.add(region.subtitleId);
      const sourceIn = numeric(region.sourceIn);
      const sourceOut = numeric(region.sourceOut);
      if (!finite(region.sourceIn) || !finite(region.sourceOut) || sourceIn < 0 || sourceOut <= sourceIn) {
        errors.push(`${label}: source end must be after source start.`);
      }
      if (asset && sourceOut > numeric(asset.duration) + 0.025) errors.push(`${label}: region exceeds the narration file.`);
      const regionDuration = Math.max(0, sourceOut - sourceIn);
      if (regionDuration > numeric(subtitle.end) - numeric(subtitle.start) + 0.025) {
        errors.push(`${label}: source region is longer than its subtitle interval; trim it to fit.`);
      }
      const targetSample = Math.round(numeric(subtitle.start) * SAMPLE_RATE);
      narration.push({
        id: `narration-${region.subtitleId}`, subtitleId: region.subtitleId,
        assetId: project.narration.assetId, sourceIn, sourceOut, volume: gain,
        targetSample, targetTime: targetSample / SAMPLE_RATE,
        duration: Math.max(0, Math.min(regionDuration, duration - targetSample / SAMPLE_RATE)),
      });
    });
  }

  volume(project.settings?.originalVolume ?? 1, 'Original clip audio');
  return { fps: FPS, sampleRate: SAMPLE_RATE, totalFrames, duration, clips, sounds, narration, errors, warnings };
}

export function defaultNarrationRegions(subtitles, audioDuration) {
  const shortFile = subtitles.length > 0 && audioDuration <= Number(subtitles[0].start);
  return subtitles.map((subtitle, index) => {
    const sourceIn = shortFile ? 0 : Math.min(audioDuration, Number(subtitle.start));
    const sourceOut = Math.min(audioDuration, shortFile
      ? Number(subtitle.end) - Number(subtitle.start) : Number(subtitle.end));
    return { subtitleId: subtitle.id, sourceIn, sourceOut: Math.max(sourceIn, sourceOut), enabled: sourceOut > sourceIn && (!shortFile || index === 0) };
  });
}
