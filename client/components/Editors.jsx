import React, { useEffect, useRef, useState } from 'react';
import { anchorAtTime, assetFor, assetUrl, describeAsset, moveItem, reconcileNarration, secondsLabel, timecode, uid } from '../lib/project.js';
import Icon from './Icon.jsx';
import { Button, EmptyState, IconButton, NumberField, PanelHeading, UploadButton, VolumeControl } from './Controls.jsx';

export const VIDEO_TYPES = '.mp4,video/mp4';
export const AUDIO_TYPES = '.mp3,.wav,.m4a,.aac,.flac,.ogg,audio/mpeg,audio/wav,audio/mp4,audio/aac,audio/flac,audio/ogg';
export const SUBTITLE_TYPES = '.srt,application/x-subrip';
export const LOGO_TYPES = '.png,image/png';

function updateClip(edit, id, patch) {
  edit((project) => ({ ...project, clips: project.clips.map((clip) => clip.id === id ? { ...clip, ...patch } : clip) }));
}

export function SourcePreview({ project, selectedClipId, onSelectClip, edit, disabled }) {
  const clip = project.clips.find((item) => item.id === selectedClipId);
  const asset = clip && assetFor(project, clip.assetId);
  const index = project.clips.findIndex((item) => item.id === selectedClipId);
  const videoRef = useRef(null);
  const trimRef = useRef(false);
  const [sourceTime, setSourceTime] = useState(0);
  const [playingTrim, setPlayingTrim] = useState(false);
  const [mediaError, setMediaError] = useState('');
  useEffect(() => {
    trimRef.current = false;
    setPlayingTrim(false);
    setSourceTime(clip?.inPoint || 0);
    setMediaError('');
  }, [project.id, clip?.id, clip?.assetId]);

  async function playTrim() {
    if (!videoRef.current || !clip) return;
    if (playingTrim) {
      videoRef.current.pause();
      trimRef.current = false;
      setPlayingTrim(false);
      return;
    }
    videoRef.current.currentTime = clip.inPoint;
    trimRef.current = true;
    setPlayingTrim(true);
    try { await videoRef.current.play(); } catch (error) {
      trimRef.current = false;
      setPlayingTrim(false);
      if (error.name !== 'AbortError') setMediaError('This source cannot be played in your browser. It may still be supported by the renderer.');
    }
  }

  return <section className="preview-panel panel" aria-label="Source video preview">
    <div className="preview-heading"><span className="eyebrow"><span className="live-dot" />Source monitor</span><span className="quiet-label">Not a composited preview</span></div>
    <div className="video-stage">
      {asset && !asset.missing ? <video key={`${project.id}-${clip.id}-${asset.id}`} ref={videoRef} src={assetUrl(project, asset)} controls preload="metadata" playsInline
        onLoadedMetadata={(event) => { event.currentTarget.currentTime = clip.inPoint; setSourceTime(clip.inPoint); }}
        onTimeUpdate={(event) => {
          setSourceTime(event.currentTarget.currentTime);
          if (trimRef.current && event.currentTarget.currentTime >= clip.outPoint) {
            event.currentTarget.pause(); trimRef.current = false; setPlayingTrim(false);
          }
        }}
        onPause={() => { trimRef.current = false; setPlayingTrim(false); }}
        onEnded={() => { trimRef.current = false; setPlayingTrim(false); }}
        onError={() => setMediaError('Browser preview unavailable for this file. Try another source format; renderer support can differ.')} />
        : <div className="monitor-empty"><div className="monitor-mark"><Icon name="film" size={35} /></div><h3>{asset?.missing ? 'Source file missing' : 'Your story starts here'}</h3><p>{asset?.missing ? 'Re-upload the source, then replace this clip from the media bin.' : 'Import a video and select a clip to preview its source.'}</p><span className="monitor-format">SOURCE PLAYBACK / LOCAL MEDIA</span></div>}
      {asset && <span className="source-badge">CLIP {String(index + 1).padStart(2, '0')}</span>}
    </div>
    {mediaError && <div className="inline-warning"><Icon name="alert" size={15} />{mediaError}</div>}
    <div className="transport">
      <div className="transport-buttons"><IconButton icon="previous" label="Preview previous clip" disabled={disabled || index <= 0} onClick={() => onSelectClip(project.clips[index - 1].id)} />
        <Button icon={playingTrim ? 'pause' : 'play'} variant="ink" className="button-small" onClick={playTrim} disabled={disabled || !asset || asset.missing || clip?.outPoint <= clip?.inPoint}>{playingTrim ? 'Pause' : 'Play trim'}</Button>
        <IconButton icon="next" label="Preview next clip" disabled={disabled || index < 0 || index >= project.clips.length - 1} onClick={() => onSelectClip(project.clips[index + 1].id)} /></div>
      <div className="transport-time"><span>{timecode(sourceTime)}</span><span className="muted"> / {timecode(asset?.duration || 0)}</span><span className="transport-unit">SOURCE</span></div>
    </div>
    {clip && <div className="trim-inspector">
      <div className="source-description"><span className="eyebrow">Selected source</span><h3 title={asset?.originalName}>{asset?.originalName || 'Missing video'}</h3><p>{describeAsset(asset)}</p></div>
      <div className="trim-grid"><div><NumberField label="Source in" value={clip.inPoint} max={asset?.duration} onChange={(inPoint) => updateClip(edit, clip.id, { inPoint })} disabled={disabled} /><button type="button" className="text-button" disabled={disabled || !asset || asset.missing} onClick={() => updateClip(edit, clip.id, { inPoint: Number(sourceTime.toFixed(3)) })}>Set from playhead</button></div>
        <div><NumberField label="Source out" value={clip.outPoint} max={asset?.duration} onChange={(outPoint) => updateClip(edit, clip.id, { outPoint })} disabled={disabled} /><button type="button" className="text-button" disabled={disabled || !asset || asset.missing} onClick={() => updateClip(edit, clip.id, { outPoint: Number(sourceTime.toFixed(3)) })}>Set from playhead</button></div>
        <div className="trim-length"><span className="field-label">In the sequence</span><strong>{timecode(project.timeline.clips.find((item) => item.id === clip.id)?.duration || 0)}</strong><span>{project.timeline.clips.find((item) => item.id === clip.id)?.durationFrames || 0} frames</span></div>
      </div>
    </div>}
    <p className="preview-note"><Icon name="info" size={14} />Native source playback only. Subtitles, voiceover, effects, and logo are combined during render.</p>
  </section>;
}

function TimelineOverview({ project, selectedClipId, onSelectClip }) {
  const { timeline } = project;
  const total = timeline.duration || 1;
  const position = (start, duration) => ({ left: `${Math.max(0, Math.min(100, start / total * 100))}%`, width: `${Math.max(0.4, Math.min(duration / total * 100, 100 - start / total * 100))}%` });
  return <div className="timeline-overview" aria-label="Simplified assembly timeline, not a live composited preview">
    <div className="timeline-ruler"><span>TIME</span><div>{[0, 0.25, 0.5, 0.75, 1].map((fraction) => <span key={fraction}>{timecode(timeline.duration * fraction, 1)}</span>)}</div></div>
    <div className="timeline-lane video-lane"><span>VIDEO</span><div>{timeline.clips.map((clip, index) => <button type="button" key={clip.id} className={`timeline-block ${clip.id === selectedClipId ? 'selected' : ''}`} style={position(clip.start, clip.duration)} onClick={() => onSelectClip(clip.id)} title={`Clip ${index + 1}: ${assetFor(project, clip.assetId)?.originalName || 'missing'} / ${timecode(clip.start)} / ${clip.durationFrames} frames`}><span>{String(index + 1).padStart(2, '0')}</span></button>)}{!timeline.clips.length && <span className="lane-placeholder">No clips in sequence</span>}</div></div>
    <div className="timeline-lane voice-lane"><span>VOICE</span><div>{timeline.narration.map((region) => <span key={region.id} className="timeline-block" style={position(region.targetTime, region.duration)} title={`Narration at ${timecode(region.targetTime)} / ${secondsLabel(region.duration)}`}>VO</span>)}</div></div>
    <div className="timeline-lane sound-lane"><span>SFX</span><div>{timeline.sounds.map((sound) => <span key={sound.id} className="timeline-block" style={position(sound.targetTime, sound.duration)} title={`${assetFor(project, sound.assetId)?.originalName || 'Sound'} at ${timecode(sound.targetTime)}`}>FX</span>)}</div></div>
    <div className="timeline-lane text-lane"><span>TEXT</span><div>{project.subtitles.map((subtitle) => <span key={subtitle.id} className="timeline-block" style={position(subtitle.start, Math.max(0, subtitle.end - subtitle.start))} title={subtitle.text}>T</span>)}</div></div>
  </div>;
}

export function SequenceEditor({ project, selectedClipId, onSelectClip, edit, onUpload, disabled, onRemoveClip }) {
  const [dragged, setDragged] = useState(null);
  const [dragOver, setDragOver] = useState(null);
  const [fileOver, setFileOver] = useState(false);
  const clipAssets = project.assets.filter((asset) => asset.kind === 'clip');
  return <section className={`panel editor-panel ${fileOver ? 'file-over' : ''}`}
    onDragOver={(event) => { if (!disabled && event.dataTransfer.types.includes('Files')) { event.preventDefault(); setFileOver(true); } }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFileOver(false); }}
    onDrop={(event) => {
      setFileOver(false);
      if (!disabled && event.dataTransfer.files.length) { event.preventDefault(); onUpload('clip', Array.from(event.dataTransfer.files)); }
    }}>
    <PanelHeading eyebrow="01 / Assembly" title="The sequence"><UploadButton kind="clips" accept={VIDEO_TYPES} multiple disabled={disabled} onFiles={(files) => onUpload('clip', files)} compact>Add MP4 clips</UploadButton></PanelHeading>
    <TimelineOverview project={project} selectedClipId={selectedClipId} onSelectClip={onSelectClip} />
    <div className="sequence-caption"><span><Icon name="layers" size={14} />{project.clips.length} {project.clips.length === 1 ? 'clip' : 'clips'} / {project.timeline.totalFrames} frames</span><span>Drag to reorder or use the arrows</span></div>
    {!project.clips.length ? <EmptyState title="Make the first cut" compact action={<UploadButton kind="clips" accept={VIDEO_TYPES} multiple disabled={disabled} variant="primary" onFiles={(files) => onUpload('clip', files)}>Import MP4 videos</UploadButton>}>Drop MP4 videos here or import several at once. Their input order becomes your sequence.</EmptyState>
      : <ol className="clip-list">{project.clips.map((clip, index) => {
        const asset = assetFor(project, clip.assetId);
        const computed = project.timeline.clips.find((item) => item.id === clip.id);
        return <li key={clip.id} className={`clip-row ${clip.id === selectedClipId ? 'is-selected' : ''} ${dragOver === clip.id ? 'drag-over' : ''} ${asset?.missing ? 'is-missing' : ''}`}
          onDragOver={(event) => { if (dragged && !disabled) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDragOver(clip.id); } }}
          onDrop={(event) => {
            if (!dragged || disabled) return;
            event.preventDefault(); event.stopPropagation();
            edit((value) => ({ ...value, clips: moveItem(value.clips, dragged, index) }));
            setDragged(null); setDragOver(null);
          }}>
          <button type="button" className="drag-handle" aria-label={`Drag clip ${index + 1} to reorder; arrow buttons also available`} title="Drag to reorder" draggable={!disabled} disabled={disabled}
            onDragStart={(event) => { event.dataTransfer.setData('text/plain', clip.id); event.dataTransfer.effectAllowed = 'move'; setDragged(clip.id); }}
            onDragEnd={() => { setDragged(null); setDragOver(null); }}><Icon name="grip" size={16} /></button>
          <button type="button" className="clip-select" onClick={() => onSelectClip(clip.id)} aria-pressed={clip.id === selectedClipId}>
            <span className="clip-number">{String(index + 1).padStart(2, '0')}</span><span className="clip-description"><strong>{asset?.originalName || 'Missing source'}</strong><span>{timecode(clip.inPoint)} to {timecode(clip.outPoint)} source{asset?.missing ? ' / media missing' : ''}</span></span>
            <span className="clip-clock"><strong>{timecode(computed?.duration)}</strong><span>@ {timecode(computed?.start)}</span></span>
          </button>
          <div className="clip-actions"><IconButton icon="up" label={`Move clip ${index + 1} earlier`} disabled={disabled || index === 0} onClick={() => edit((value) => ({ ...value, clips: moveItem(value.clips, clip.id, index - 1) }))} />
            <IconButton icon="down" label={`Move clip ${index + 1} later`} disabled={disabled || index === project.clips.length - 1} onClick={() => edit((value) => ({ ...value, clips: moveItem(value.clips, clip.id, index + 1) }))} />
            <IconButton icon="trash" label={`Remove clip ${index + 1}`} disabled={disabled} onClick={() => onRemoveClip(clip)} /></div>
        </li>;
      })}</ol>}
    <p className="technical-note"><Icon name="info" size={14} />Clip lengths are rounded to 30 fps. Every start is the sum of preceding frame-quantized durations; audio is anchored at 48 kHz.</p>
    {!!clipAssets.length && <details className="media-bin"><summary><span><Icon name="folder" size={16} />Source media bin</span><span>{clipAssets.length} files<Icon name="down" size={15} /></span></summary><p>Original uploads are retained when a clip is removed. Add a source again to use another trim.</p><div className="media-bin-list">{clipAssets.map((asset) => <div className="bin-asset" key={asset.id}><Icon name="film" size={20} /><div><strong title={asset.originalName}>{asset.originalName}</strong><span>{describeAsset(asset)}</span></div><IconButton icon="plus" label={`Add ${asset.originalName} to sequence`} disabled={disabled || asset.missing} onClick={() => {
      const clip = { id: uid(), assetId: asset.id, inPoint: 0, outPoint: asset.duration };
      edit((value) => ({ ...value, clips: [...value.clips, clip] })); onSelectClip(clip.id);
    }} /></div>)}</div></details>}
  </section>;
}

export function SubtitleEditor({ project, edit, onUpload, disabled }) {
  function changeSubtitles(updater) {
    edit((value) => {
      const subtitles = updater(value.subtitles);
      return { ...value, subtitles, narration: reconcileNarration(value.narration, subtitles, assetFor(value, value.narration?.assetId)) };
    });
  }
  function addSubtitle() {
    const latestEnd = Math.max(0, ...project.subtitles.map((subtitle) => Number(subtitle.end) || 0));
    const start = project.timeline.duration ? Math.min(latestEnd, Math.max(0, project.timeline.duration - 1)) : latestEnd;
    const end = project.timeline.duration > start ? Math.min(start + 2, project.timeline.duration) : start + 2;
    changeSubtitles((subtitles) => [...subtitles, { id: uid(), start, end, text: '' }]);
  }
  return <section className="panel editor-panel">
    <PanelHeading eyebrow="02 / Captions" title="Words on screen"><div className="heading-actions"><UploadButton kind="subtitles" accept={SUBTITLE_TYPES} disabled={disabled} onFiles={(files) => onUpload('subtitles', files)} compact>Import SRT</UploadButton><Button icon="plus" className="button-small" disabled={disabled} onClick={addSubtitle}>Add row</Button></div></PanelHeading>
    <div className="editor-intro"><p>Times refer to the assembled film, in seconds. Importing a subtitle file replaces these rows.</p><span className="count-badge">{project.subtitles.length} rows</span></div>
    {!project.subtitles.length ? <EmptyState icon="subtitles" title="Give your film a voice" compact action={<Button icon="plus" variant="primary" disabled={disabled} onClick={addSubtitle}>Write a subtitle</Button>}>Import an SRT file, or write captions here. Each row can also anchor a narration region.</EmptyState>
      : <div className="subtitle-list">{project.subtitles.map((subtitle, index) => <div className="subtitle-row" key={subtitle.id}>
        <div className="subtitle-index"><span>{String(index + 1).padStart(2, '0')}</span>{project.narration?.regions.some((region) => region.subtitleId === subtitle.id && region.enabled) && <Icon name="mic" size={13} />}</div>
        <NumberField label="Start" value={subtitle.start} max={project.timeline.duration || undefined} disabled={disabled} onChange={(start) => changeSubtitles((rows) => rows.map((row) => row.id === subtitle.id ? { ...row, start } : row))} />
        <NumberField label="End" value={subtitle.end} max={project.timeline.duration || undefined} disabled={disabled} onChange={(end) => changeSubtitles((rows) => rows.map((row) => row.id === subtitle.id ? { ...row, end } : row))} />
        <label className="subtitle-text"><span className="field-label">Subtitle text</span><textarea aria-label={`Subtitle ${index + 1} text`} rows="2" value={subtitle.text} placeholder="Write the line that appears on screen..." disabled={disabled} onChange={(event) => changeSubtitles((rows) => rows.map((row) => row.id === subtitle.id ? { ...row, text: event.target.value } : row))} /></label>
        <IconButton icon="trash" label={`Remove subtitle ${index + 1} and its narration mapping`} disabled={disabled} onClick={() => changeSubtitles((rows) => rows.filter((row) => row.id !== subtitle.id))} />
      </div>)}</div>}
    <p className="technical-note"><Icon name="link" size={14} />Changing caption times moves their narration targets without changing your source In / Out regions. New rows start with narration disabled.</p>
  </section>;
}

function NarrationEditor({ project, edit, onUpload, disabled }) {
  const narration = project.narration;
  const assets = project.assets.filter((asset) => asset.kind === 'narration');
  const asset = assetFor(project, narration?.assetId);
  const mappedNarration = reconcileNarration(narration, project.subtitles, asset);
  const audioRef = useRef(null);
  const regionEndRef = useRef(null);
  const [listeningId, setListeningId] = useState(null);
  const [previewError, setPreviewError] = useState('');
  useEffect(() => { regionEndRef.current = null; setListeningId(null); setPreviewError(''); }, [asset?.id, project.id]);

  function patchRegion(subtitle, patch) {
    edit((value) => {
      const current = reconcileNarration(value.narration, value.subtitles, assetFor(value, value.narration?.assetId));
      if (!current) return value;
      return { ...value, narration: { ...current, regions: current.regions.map((region) => region.subtitleId === subtitle.id ? { ...region, ...patch } : region) } };
    });
  }

  async function listen(region) {
    const audio = audioRef.current;
    if (!audio) return;
    if (listeningId === region.subtitleId) { audio.pause(); regionEndRef.current = null; setListeningId(null); return; }
    audio.currentTime = region.sourceIn;
    regionEndRef.current = region.sourceOut;
    setListeningId(region.subtitleId);
    try { await audio.play(); } catch (error) {
      regionEndRef.current = null; setListeningId(null);
      if (error.name !== 'AbortError') setPreviewError('Narration preview is not supported by this browser.');
    }
  }

  return <section className="audio-section">
    <div className="section-heading"><div><h3><Icon name="mic" size={18} />Narration</h3><p>One source file. Precisely mapped to your subtitle rows.</p></div><UploadButton kind="narration" accept={AUDIO_TYPES} disabled={disabled} onFiles={(files) => onUpload('narration', files)} compact>{narration ? 'Replace source' : 'Upload voiceover'}</UploadButton></div>
    {!!assets.length && <label className="select-field"><span className="field-label">Narration source</span><select value={narration?.assetId || ''} disabled={disabled} onChange={(event) => {
      const assetId = event.target.value;
      edit((value) => ({ ...value, narration: assetId ? reconcileNarration(value.narration ? { ...value.narration, assetId } : { assetId, volume: 1, regions: [] }, value.subtitles, assetFor(value, assetId)) : null }));
    }}><option value="">No narration</option>{assets.map((source) => <option key={source.id} value={source.id}>{source.originalName}{source.missing ? ' (missing)' : ''}</option>)}</select></label>}
    {!narration ? <EmptyState icon="mic" title="Add your voice" compact>Upload narration after adding subtitles for automatic initial mapping. Source regions remain editable and are never stretched.</EmptyState>
      : <><div className="audio-source"><div className="audio-source-meta"><Icon name="wave" size={23} /><div><strong>{asset?.originalName || 'Missing narration source'}</strong><span>{describeAsset(asset)}</span></div></div>
        {asset && !asset.missing && <audio ref={audioRef} key={asset.id} src={assetUrl(project, asset)} controls preload="metadata" onTimeUpdate={(event) => {
          if (regionEndRef.current !== null && event.currentTarget.currentTime >= regionEndRef.current) { event.currentTarget.pause(); regionEndRef.current = null; setListeningId(null); }
        }} onPause={() => { regionEndRef.current = null; setListeningId(null); }} onEnded={() => { regionEndRef.current = null; setListeningId(null); }} onError={() => setPreviewError('Browser preview unavailable. The source may still be supported by the renderer.')} />}
        {previewError && <p className="inline-warning">{previewError}</p>}
        <VolumeControl value={narration.volume} label="Narration volume" disabled={disabled} onChange={(volume) => edit((value) => ({ ...value, narration: { ...value.narration, volume } }))} />
      </div>
      {!project.subtitles.length ? <p className="inline-warning"><Icon name="info" size={15} />Add subtitle rows to create narration targets.</p>
        : <div className="narration-list">{project.subtitles.map((subtitle, index) => {
          const region = mappedNarration.regions.find((item) => item.subtitleId === subtitle.id);
          return <div className={`narration-row ${region.enabled ? 'enabled' : ''}`} key={subtitle.id}>
            <div className="narration-row-title"><label className="check-label"><input type="checkbox" checked={Boolean(region.enabled)} disabled={disabled} onChange={(event) => patchRegion(subtitle, { enabled: event.target.checked })} /><span>Row {String(index + 1).padStart(2, '0')}</span></label><span className="target-badge"><Icon name="link" size={12} />at {timecode(subtitle.start)}</span></div>
            <p className="narration-caption">{subtitle.text || 'Untitled subtitle'}</p>
            <div className="region-fields"><NumberField label="Source in" value={region.sourceIn} max={asset?.duration} disabled={disabled} onChange={(sourceIn) => patchRegion(subtitle, { sourceIn })} /><NumberField label="Source out" value={region.sourceOut} max={asset?.duration} disabled={disabled} onChange={(sourceOut) => patchRegion(subtitle, { sourceOut })} /><Button icon={listeningId === subtitle.id ? 'pause' : 'play'} className="button-small" disabled={disabled || !asset || asset.missing || region.sourceOut <= region.sourceIn} onClick={() => listen(region)}>{listeningId === subtitle.id ? 'Pause' : 'Listen'}</Button></div>
            <div className="region-detail"><span>{secondsLabel(Math.max(0, region.sourceOut - region.sourceIn))} source / {secondsLabel(subtitle.end - subtitle.start)} subtitle window</span><span>{region.enabled ? 'Mapped' : 'Disabled'}</span></div>
          </div>;
        })}</div>}
      <p className="technical-note"><Icon name="info" size={14} />Enabled regions play at subtitle start, at their original speed. Trim a region to fit its subtitle window; caption edits do not re-slice it.</p></>}
  </section>;
}

function SoundEditor({ project, selectedClipId, edit, onUpload, disabled }) {
  const assets = project.assets.filter((asset) => asset.kind === 'sound');
  function patchSound(id, patch) { edit((value) => ({ ...value, sounds: value.sounds.map((sound) => sound.id === id ? { ...sound, ...patch } : sound) })); }
  function addSound(asset) {
    const clipId = project.clips.find((clip) => clip.id === selectedClipId)?.id || project.clips[0]?.id;
    if (!clipId) return;
    edit((value) => ({ ...value, sounds: [...value.sounds, { id: uid(), assetId: asset.id, clipId, offset: 0, volume: 1 }] }));
  }
  return <section className="audio-section sound-section">
    <div className="section-heading"><div><h3><Icon name="wave" size={18} />Sound library</h3><p>WAV, MP3, M4A, AAC, OGG, or FLAC. Listen, then anchor to a clip.</p></div><UploadButton kind="sounds" accept={AUDIO_TYPES} multiple disabled={disabled} onFiles={(files) => onUpload('sound', files)} compact>Add sounds</UploadButton></div>
    {!assets.length ? <EmptyState icon="wave" title="A little atmosphere" compact>Import sound effects or music. You can place the same source multiple times with independent timing and volume.</EmptyState>
      : <div className="sound-library">{assets.map((asset) => <div className="sound-library-item" key={asset.id}><div className="sound-source-label"><span className="sound-icon"><Icon name="wave" size={20} /></span><div><strong title={asset.originalName}>{asset.originalName}</strong><span>{describeAsset(asset)}</span></div><Button icon="plus" className="button-small" disabled={disabled || !project.clips.length || asset.missing} onClick={() => addSound(asset)}>Place</Button></div>{!asset.missing && <audio src={assetUrl(project, asset)} controls preload="metadata" aria-label={`Preview ${asset.originalName}`} />}</div>)}</div>}
    {!!assets.length && !project.clips.length && <p className="inline-warning">Add a clip to the sequence before placing a sound.</p>}
    <div className="placement-heading"><h4>Anchored placements</h4><span className="count-badge">{project.sounds.length}</span></div>
    {!project.sounds.length ? <p className="quiet-placeholder">No effects placed. Use <strong>Place</strong> on a sound above to attach it to the selected clip.</p>
      : <div className="sound-placements">{project.sounds.map((sound, index) => {
        const computed = project.timeline.sounds.find((item) => item.id === sound.id);
        const anchor = project.timeline.clips.find((clip) => clip.id === sound.clipId);
        return <div className="sound-placement" key={sound.id}>
          <div className="placement-title"><span className="eyebrow">SFX {String(index + 1).padStart(2, '0')}</span><span className="target-badge"><Icon name="clock" size={12} />{timecode(computed?.targetTime)}</span><IconButton icon="trash" label={`Remove sound placement ${index + 1}`} disabled={disabled} onClick={() => edit((value) => ({ ...value, sounds: value.sounds.filter((item) => item.id !== sound.id) }))} /></div>
          <label className="select-field"><span className="field-label">Sound source</span><select value={sound.assetId} disabled={disabled} onChange={(event) => patchSound(sound.id, { assetId: event.target.value })}>{!assets.some((asset) => asset.id === sound.assetId) && <option value={sound.assetId}>Missing source</option>}{assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.originalName}{asset.missing ? ' (missing)' : ''}</option>)}</select></label>
          <div className="placement-fields"><label className="select-field"><span className="field-label">Anchor clip</span><select value={sound.clipId} disabled={disabled} onChange={(event) => patchSound(sound.id, { clipId: event.target.value })}>{!anchor && <option value={sound.clipId}>Choose a clip</option>}{project.clips.map((clip, clipIndex) => <option key={clip.id} value={clip.id}>{String(clipIndex + 1).padStart(2, '0')} / {assetFor(project, clip.assetId)?.originalName || 'Missing source'}</option>)}</select></label>
            <NumberField label="Clip offset" value={sound.offset} max={anchor?.duration} disabled={disabled} onChange={(offset) => patchSound(sound.id, { offset })} />
            <NumberField label="Absolute time" value={computed?.targetTime || 0} max={project.timeline.duration} disabled={disabled} onChange={(time) => { const derived = anchorAtTime(project.timeline, time); if (derived) patchSound(sound.id, derived); }} />
          </div>
          <p className="placement-note">Offset is measured from the trimmed clip start. Editing absolute time derives its clip anchor; reordering keeps the effect attached.</p>
          <VolumeControl label={`Effect ${index + 1} volume`} value={sound.volume} disabled={disabled} onChange={(volume) => patchSound(sound.id, { volume })} />
          <div className="sample-readout"><span>Target sample <strong>{computed?.targetSample ?? '--'}</strong></span><span>{secondsLabel(computed?.duration)} in output</span></div>
        </div>;
      })}</div>}
  </section>;
}

export function AudioEditor(props) {
  return <section className="panel editor-panel"><PanelHeading eyebrow="03 / Sound design" title="Audio layers" /><div className="editor-intro"><p>Source previews are independent. The renderer mixes your layers into the final film.</p></div><NarrationEditor {...props} /><SoundEditor {...props} /></section>;
}

export function BrandingEditor({ project, edit, onUpload, disabled }) {
  const asset = assetFor(project, project.logo?.assetId);
  const assets = project.assets.filter((item) => item.kind === 'logo');
  const [imageError, setImageError] = useState(false);
  useEffect(() => setImageError(false), [asset?.id, project.id]);
  return <section className="panel editor-panel"><PanelHeading eyebrow="04 / Identity" title="The finishing mark"><UploadButton kind="logo" accept={LOGO_TYPES} disabled={disabled} onFiles={(files) => onUpload('logo', files)} compact>{project.logo ? 'Replace logo' : 'Upload logo'}</UploadButton></PanelHeading>
    <div className="editor-intro"><p>Upload a PNG, preferably with transparency. The renderer scales it to 130 px wide and places it 20 px from the top-left corner.</p></div>
    {!!assets.length && <label className="select-field"><span className="field-label">Logo source</span><select value={project.logo?.assetId || ''} disabled={disabled} onChange={(event) => edit((value) => ({ ...value, logo: event.target.value ? { assetId: event.target.value } : null }))}><option value="">No logo</option>{assets.map((source) => <option key={source.id} value={source.id}>{source.originalName}{source.missing ? ' (missing)' : ''}</option>)}</select></label>}
    {asset ? <div className="logo-source"><div className="logo-preview">{!asset.missing && !imageError ? <img src={assetUrl(project, asset)} alt={`Source logo: ${asset.originalName}`} onError={() => setImageError(true)} /> : <span><Icon name="image" size={30} />Logo source unavailable</span>}<span className="logo-preview-label">TRANSPARENCY / SOURCE PREVIEW</span></div><div className="logo-details"><h3>{asset.originalName}</h3><p>{describeAsset(asset)}</p><Button icon="trash" className="button-small" disabled={disabled} onClick={() => edit((value) => ({ ...value, logo: null }))}>Remove from film</Button></div></div>
      : <EmptyState icon="image" title="Leave your signature" compact action={<UploadButton kind="logo" accept={LOGO_TYPES} disabled={disabled} variant="primary" onFiles={(files) => onUpload('logo', files)}>Choose a logo</UploadButton>}>A clean mark, an identity, a final touch. Keep it simple and let the film do the talking.</EmptyState>}
    <p className="technical-note"><Icon name="info" size={14} />This panel previews the source image, not its final placement. Exported project JSON references media; it does not embed the files.</p>
  </section>;
}

function measured(value) { return value === null || value === undefined || !Number.isFinite(Number(value)) ? '--' : `${Number(value).toFixed(3)} s`; }

export function RenderEditor({ project, job, jobId, jobError, jobMissing, log, logError, onRender, onCancel, onRetry, disabled, canRender }) {
  const active = Boolean(jobId && !jobMissing && (!job || ['queued', 'running'].includes(job.status)));
  const progress = Math.max(0, Math.min(100, Number(job?.progress) || 0));
  const verification = job?.verification;
  const [verificationQuality, setVerificationQuality] = useState('1080p');
  const report = verification?.copies?.[verificationQuality] || verification;
  const logRef = useRef(null);
  const logFollowRef = useRef(true);
  useEffect(() => { if (logRef.current && logFollowRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [log]);
  useEffect(() => { setVerificationQuality('1080p'); logFollowRef.current = true; }, [jobId]);
  return <section className="panel editor-panel render-editor"><PanelHeading eyebrow="05 / Delivery" title="Render & verify"><span className="format-tag">MP4 / H.264</span></PanelHeading>
    <div className="render-intro"><div><h3>One sequence. Two ready-to-use files.</h3><p>Video, captions, narration, effects, and logo, assembled locally. Audio sync is checked against the encoded output, not a simulated preview.</p></div><Button icon="play" variant="primary" onClick={onRender} disabled={disabled || !canRender || active}>{active ? 'Render in progress' : 'Render film'}</Button></div>
    <div className="output-formats">{[['1080p', 1920, 1080, 'Full HD'], ['720p', 1280, 720, 'Compact HD']].map(([quality, width, height, label]) => {
      const output = job?.outputs?.[quality];
      return <div className={`output-format ${output ? 'output-ready' : ''}`} key={quality}><span className="quality-label">{label}</span><h3>{quality}<span>{output ? `${output.width} x ${output.height}` : `${width} x ${height}`}</span></h3><div className="output-footer"><span>{output ? timecode(output.duration) : timecode(project.timeline.duration)} / MP4</span>{output ? <a className="button button-ink button-small" href={output.url} download={output.filename}><Icon name="download" size={16} />Download</a> : <span className="muted">{active ? 'Rendering' : 'Not rendered'}</span>}</div>{output && <p className="output-filename" title={output.filename}>{output.filename}</p>}</div>;
    })}</div>
    {jobError && <div className="error-banner" role="alert"><Icon name="alert" /><span>{jobError}</span><Button icon="refresh" className="button-small" disabled={disabled} onClick={onRetry}>Retry status</Button></div>}
    {jobId && <div className={`job-card job-${job?.status || 'queued'}`}><div className="job-heading"><div><span className="eyebrow">{job ? job.status.replaceAll('_', ' ') : 'Connecting to job'}</span><h3>{job?.stage?.replaceAll('_', ' ').replaceAll('-', ' ') || 'Waiting for job status'}</h3></div><strong>{job ? `${Math.round(progress)}%` : '--'}</strong></div>
      <progress className="render-progress" value={progress} max="100" aria-label="Render progress" />
      <p>{job?.message || 'Requesting the latest render status from the backend.'}</p><div className="job-footer"><span className="mono">Job {jobId.slice(0, 8)}</span>{active ? <Button icon="stop" className="button-small" disabled={disabled} onClick={onCancel}>Cancel render</Button> : <span>{job?.status === 'completed' ? 'Render finished' : job?.status === 'cancelled' ? 'Cancelled' : job?.status === 'failed' ? 'Render failed' : 'Status unavailable'}</span>}</div>
      {job?.error && <div className="inline-error" role="alert">{typeof job.error === 'string' ? job.error : JSON.stringify(job.error)}</div>}
      <p className="snapshot-note">This job uses its saved snapshot. Subsequent edits require a new render.</p>
    </div>}
    <div className="verification-heading"><h3><Icon name="link" size={18} />Audio sync check</h3>{verification && <span className={`status-badge ${verification.passed ? 'status-success' : 'status-error'}`}><Icon name={verification.passed ? 'check' : 'alert'} size={14} />{verification.passed ? 'Passed' : 'Review needed'}</span>}</div>
    {!verification ? <div className="verification-empty"><Icon name="clock" size={20} /><p>{job?.status === 'completed' ? 'No verification report was returned for this job.' : 'No measurements yet. The sync report appears after the rendered audio is analyzed.'}</p></div>
      : <>{verification.copies && <div className="verification-copies" role="group" aria-label="Choose encoded copy for audio sync measurements">{Object.entries(verification.copies).map(([quality, copy]) => <button type="button" key={quality} className={quality === verificationQuality ? 'active' : ''} aria-pressed={quality === verificationQuality} onClick={() => setVerificationQuality(quality)}><span>{quality} measurements</span><Icon name={copy.passed ? 'check' : 'alert'} size={13} /></button>)}</div>}
        <p className="verification-description">Measured timing tolerance: +/- {measured(report.toleranceSeconds)}. Results below are returned by the backend verifier.</p>
        {!!report.events?.length ? <div className="table-scroll"><table className="sync-table"><thead><tr><th>Audio event</th><th>Target</th><th>Measured</th><th>Deviation</th><th>Confidence</th><th>Result</th></tr></thead><tbody>{report.events.map((event, index) => {
          const muted = event.passed === true && event.measuredSeconds === null;
          return <tr key={event.id || index}>
            <td><strong>{event.label || event.id}</strong><span>{event.kind}{event.message ? ` / ${event.message}` : ''}</span>{event.expectedPeakSeconds != null && <span>Peak: {measured(event.expectedPeakSeconds)} expected / {measured(event.actualPeakSeconds)} actual</span>}</td>
            <td>{measured(event.targetSeconds)}</td><td>{measured(event.measuredSeconds)}</td>
            <td className={event.passed === false ? 'negative-text' : ''}>{event.deviationSeconds == null ? '--' : `${Number(event.deviationSeconds) > 0 ? '+' : ''}${Number(event.deviationSeconds).toFixed(3)} s`}</td>
            <td>{typeof event.confidence === 'number' ? event.confidence.toFixed(2) : event.confidence || '--'}</td>
            <td><span className={`status-badge ${muted ? 'status-neutral' : event.passed === true ? 'status-success' : event.passed === false ? 'status-error' : 'status-neutral'}`}>{muted ? 'Muted' : event.passed === true ? 'Pass' : event.passed === false ? 'Fail' : 'Not checked'}</span></td>
          </tr>;
        })}</tbody></table></div> : <p className="quiet-placeholder">The verifier returned no audio events.</p>}
        {verification.summary && <div className="verification-summary">{typeof verification.summary === 'string' ? verification.summary : Object.entries(verification.summary).map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`).join(' / ')}</div>}</>}
    <details className="render-log" open={Boolean(jobId)}><summary><span><Icon name="menu" size={16} />Render log</span><span>{active ? 'Live / 1s updates' : 'Backend output'}<Icon name="down" size={15} /></span></summary>{logError && <p className="inline-warning">Log unavailable: {logError}</p>}<pre ref={logRef} tabIndex="0" aria-label="Backend render log" onScroll={(event) => { const element = event.currentTarget; logFollowRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 35; }}>{log ? log.slice(-30000) : jobId ? 'Waiting for backend log output...' : 'Render a film to view the backend log.'}</pre>{log.length > 30000 && <p className="log-truncation">Showing the latest 30,000 characters. The full log is available below.</p>}{job?.logUrl && <a className="log-link" href={job.logUrl} target="_blank" rel="noreferrer">Open complete log<Icon name="external" size={13} /></a>}</details>
  </section>;
}
