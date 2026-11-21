import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspace } from './hooks/useWorkspace.js';
import { assetFor, renderIssues, timecode } from './lib/project.js';
import Icon from './components/Icon.jsx';
import { Button, IconButton, Modal, UploadButton, VolumeControl } from './components/Controls.jsx';
import { AudioEditor, BrandingEditor, RenderEditor, SequenceEditor, SourcePreview, SubtitleEditor } from './components/Editors.jsx';

const tabs = [
  { id: 'sequence', label: 'Sequence', icon: 'film' },
  { id: 'subtitles', label: 'Subtitles', icon: 'subtitles' },
  { id: 'audio', label: 'Audio layers', icon: 'wave' },
  { id: 'branding', label: 'Branding', icon: 'image' },
  { id: 'render', label: 'Render & verify', icon: 'play' },
];

function ProjectName({ name, onChange, disabled }) {
  const [draft, setDraft] = useState(name);
  const [focused, setFocused] = useState(false);
  const cancelRef = useRef(false);
  useEffect(() => { if (!focused) setDraft(name); }, [name, focused]);
  return <input className="project-name" type="text" aria-label="Project name, editable" title="Click to rename this project" value={draft} maxLength="120" disabled={disabled}
    onFocus={() => { cancelRef.current = false; setFocused(true); }} onChange={(event) => setDraft(event.target.value)}
    onBlur={() => { const next = cancelRef.current ? name : draft.trim() || name; setDraft(next); setFocused(false); if (next !== name) onChange(next); }}
    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { cancelRef.current = true; event.currentTarget.blur(); } }} />;
}

function SaveIndicator({ state, savedAt }) {
  const labels = { saved: 'All changes saved', saving: 'Saving changes', dirty: 'Unsaved changes', error: 'Save failed' };
  return <span className={`save-indicator save-${state}`} role="status" title={savedAt ? `Last saved ${new Date(savedAt).toLocaleString()}` : undefined}>
    {state === 'saving' ? <span className="spinner" /> : <Icon name={state === 'saved' ? 'check' : state === 'error' ? 'alert' : 'clock'} size={14} />}{labels[state]}
  </span>;
}

function ToolStatus({ health, error, onReconnect, disabled }) {
  const tools = health?.tools;
  const ready = Boolean(health?.ok && tools?.ffmpeg?.available && tools?.ffprobe?.available && tools?.font?.available && tools?.ffmpeg?.libass !== false);
  return <div className="tool-status"><div className="tool-status-heading"><span className={`system-dot ${ready ? 'ready' : error || health ? 'unavailable' : ''}`} /><span>{ready ? 'Local engine ready' : error ? 'API offline' : health ? 'Toolchain needs attention' : 'Checking local engine'}</span></div>
    <details><summary>Local toolchain<Icon name="down" size={13} /></summary><div className="tool-details">{[['ffmpeg', 'Video encoder'], ['ffprobe', 'Media analyzer'], ['font', 'Subtitle font']].map(([key, label]) => <div key={key} title={tools?.[key]?.path || tools?.[key]?.name || ''}><span>{label}</span><span className={tools?.[key]?.available ? 'tool-available' : ''}>{tools ? tools[key]?.available ? 'Ready' : 'Missing' : 'Unknown'}</span></div>)}{tools?.font?.name && <p>Font: {tools.font.name}</p>}{health?.outputDirectory && <p className="output-directory" title={health.outputDirectory}>OUTPUT / {health.outputDirectory}</p>}{error && <p>{error}</p>}<button type="button" className="sidebar-text-button" disabled={disabled} onClick={onReconnect}><Icon name="refresh" size={13} />Recheck connection</button></div></details>
  </div>;
}

function Welcome({ onCreate, onImport, disabled, loading }) {
  return <div className="welcome"><div className="welcome-kicker"><span className="eyebrow">YOUR LOCAL EDITING ROOM</span><span className="welcome-rule" /></div><h1>A considered cut.<br /><span>A story well told.</span></h1><p className="welcome-description">Turn your clips into a finished film. Arrange the sequence, give every sound its place, and deliver with confidence.</p>
    <div className="welcome-actions"><Button icon="plus" variant="primary" disabled={disabled || loading} onClick={onCreate}>{loading ? 'Opening workspace...' : 'Create a project'}</Button><UploadButton kind="project JSON" accept=".json,application/json" disabled={disabled || loading} onFiles={(files) => onImport(files[0])}>Load project JSON</UploadButton></div>
    <div className="welcome-illustration" aria-hidden="true"><div className="illustration-monitor"><div className="illustration-top"><span /><span /><span /></div><div className="illustration-frame"><div className="frame-corner top-left" /><div className="frame-corner top-right" /><Icon name="play" size={44} /><div className="frame-corner bottom-left" /><div className="frame-corner bottom-right" /></div><div className="illustration-transport"><span /><span /><span /></div></div><div className="illustration-note"><span>THE PROCESS</span><strong>Make space<br />for your story.</strong><Icon name="scissors" size={28} /></div></div>
    <div className="welcome-steps"><div><span>01</span><h3>Build the sequence</h3><p>Import, trim, and arrange your original footage.</p></div><div><span>02</span><h3>Find the rhythm</h3><p>Align narration, captions, and clip-anchored effects.</p></div><div><span>03</span><h3>Deliver the film</h3><p>Render two resolutions with measured audio sync.</p></div></div><div className="welcome-footnote"><Icon name="folder" size={14} />Local media. Local rendering. No cloud uploads.</div>
  </div>;
}

function AssemblySummary({ project, edit, disabled, job, jobId, jobMissing, onViewRender, missingTools, issues }) {
  const { timeline } = project;
  const active = jobId && !jobMissing && (!job || ['queued', 'running'].includes(job.status));
  return <>
    <section className="assembly-summary"><div className="summary-heading"><span className="eyebrow">THE FINISHED CUT</span><Icon name="clock" size={18} /></div><div className="duration-readout">{timecode(timeline.duration)}</div><div className="duration-meta"><span>Total runtime</span><span>{timeline.totalFrames.toLocaleString()} frames</span></div><div className="summary-divider" /><dl className="summary-counts"><div><dt><Icon name="film" size={15} />Video clips</dt><dd>{project.clips.length}</dd></div><div><dt><Icon name="subtitles" size={15} />Subtitle rows</dt><dd>{project.subtitles.length}</dd></div><div><dt><Icon name="mic" size={15} />Voice regions</dt><dd>{timeline.narration.length}</dd></div><div><dt><Icon name="wave" size={15} />Sound placements</dt><dd>{project.sounds.length}</dd></div><div><dt><Icon name="image" size={15} />Logo</dt><dd>{project.logo ? 'On' : 'Off'}</dd></div></dl><div className="summary-specs"><span>30 FPS</span><span>48 kHz AUDIO</span><span>16:9</span></div></section>
    <section className="panel original-audio-panel"><div className="small-panel-heading"><h3>Source audio</h3><Icon name="volume" size={17} /></div><p>Keep the original clip audio in the mix, or mute it for a clean voiceover.</p><VolumeControl label="Original clip volume" value={project.settings.originalVolume} disabled={disabled} onChange={(originalVolume) => edit((value) => ({ ...value, settings: { ...value.settings, originalVolume } }))} /></section>
    <section className="panel readiness-panel"><div className="small-panel-heading"><h3>Before you render</h3><span className={`readiness-dot ${issues.length || missingTools ? 'needs-attention' : ''}`} /></div>
      {missingTools && <div className="validation-message error-message"><Icon name="alert" size={15} /><span>The local rendering toolchain is unavailable. Check the engine status in the sidebar.</span></div>}
      {issues.slice(0, 4).map((message, index) => <div className="validation-message error-message" key={index}><Icon name="alert" size={15} /><span>{message}</span></div>)}
      {issues.length > 4 && <details className="more-issues"><summary>{issues.length - 4} more issues</summary>{issues.slice(4).map((message, index) => <p key={index}>{message}</p>)}</details>}
      {!issues.length && !missingTools && <div className="validation-message success-message"><Icon name="check" size={15} /><span>Inputs are ready. Audio sync is only confirmed after rendering.</span></div>}
      {!!timeline.warnings.length && <details className="more-issues warnings" open><summary>{timeline.warnings.length} {timeline.warnings.length === 1 ? 'timing note' : 'timing notes'}</summary>{timeline.warnings.map((message, index) => <p key={index}>{message}</p>)}</details>}
      <div className="clock-note"><Icon name="info" size={14} /><span>Video uses integer frames. Audio uses integer samples. No hidden crossfades or time stretching.</span></div>
    </section>
    <button type="button" className={`delivery-link ${active ? 'delivery-active' : ''}`} onClick={onViewRender}><span className="delivery-icon"><Icon name={active ? 'refresh' : 'download'} size={21} /></span><span><strong>{active ? 'Render in progress' : job?.outputs ? 'Your files are ready' : 'Delivery desk'}</strong><span>{active ? `${Math.round(Number(job?.progress) || 0)}% / ${job?.stage || 'Connecting'}` : '1080p + 720p / sync report'}</span></span><Icon name="arrow" size={17} /></button>
  </>;
}

export default function App() {
  const workspace = useWorkspace();
  const { project, busy, loading } = workspace;
  const [tab, setTab] = useState('sequence');
  const [selectedClipId, setSelectedClipId] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [removeClip, setRemoveClip] = useState(null);
  const closeCreate = useCallback(() => setCreateOpen(false), []);
  const closeRemove = useCallback(() => setRemoveClip(null), []);
  const disabled = Boolean(busy) || loading;
  useEffect(() => {
    if (!project?.clips.some((clip) => clip.id === selectedClipId)) setSelectedClipId(project?.clips[0]?.id || null);
  }, [project?.id, project?.clips, selectedClipId]);
  useEffect(() => { setTab('sequence'); }, [project?.id]);

  const missingTools = workspace.health?.ok === false || Boolean(workspace.healthError) || workspace.health?.tools?.ffmpeg?.available === false
    || workspace.health?.tools?.ffmpeg?.libass === false || workspace.health?.tools?.ffprobe?.available === false || workspace.health?.tools?.font?.available === false;
  const activeJob = Boolean(workspace.jobId && !workspace.jobMissing && (!workspace.job || ['queued', 'running'].includes(workspace.job.status)));
  const issues = project ? renderIssues(project) : [];
  const canRender = Boolean(project && !issues.length && !missingTools && !activeJob);
  const editorProps = { project, selectedClipId, onSelectClip: setSelectedClipId, edit: workspace.editProject, onUpload: workspace.uploadAssets, disabled };
  const startRender = async () => { setTab('render'); await workspace.renderProject(); };
  const openCreate = () => { setNewName(''); setCreateOpen(true); setSidebarOpen(false); };
  const onSelectProject = async (id) => { setSidebarOpen(false); await workspace.selectProject(id); };

  return <div className="app-shell">
    <a className="skip-link" href="#workspace">Skip to editor</a>
    {sidebarOpen && <button type="button" className="sidebar-scrim" aria-label="Close projects menu" onClick={() => setSidebarOpen(false)} />}
    <aside className={`sidebar ${sidebarOpen ? 'sidebar-open' : ''}`} aria-label="Projects and local engine">
      <div className="brand"><span className="brand-mark"><span /><span /></span><div><strong>storycut<span>.</span></strong><span>VIDEO ASSEMBLY STUDIO</span></div><button type="button" className="mobile-sidebar-close" aria-label="Close projects menu" onClick={() => setSidebarOpen(false)}><Icon name="close" /></button></div>
      <div className="sidebar-workspace-label"><span className="sidebar-dot" />Personal workspace<span className="local-tag">LOCAL</span></div>
      <Button icon="plus" className="new-project-button" variant="sidebar" disabled={disabled} onClick={openCreate}>New project</Button>
      <div className="projects-heading"><span>YOUR PROJECTS</span><span>{workspace.projects.length.toString().padStart(2, '0')}</span></div>
      <nav className="project-list" aria-label="Select project">{workspace.projects.map((item) => <button type="button" className={`project-list-item ${item.id === project?.id ? 'active' : ''}`} key={item.id} disabled={disabled} onClick={() => onSelectProject(item.id)} aria-current={item.id === project?.id ? 'page' : undefined}>
        <span className="project-item-icon"><Icon name="film" size={17} /></span><span><strong title={item.id === project?.id ? project.name : item.name}>{item.id === project?.id ? project.name : item.name}</strong><span>{timecode(item.id === project?.id ? project.timeline.duration : item.duration)}<span className="project-item-separator">/</span>{item.updatedAt ? new Date(item.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'New project'}</span></span><span className="project-active-dot" />
      </button>)}{!workspace.projects.length && <div className="no-projects"><Icon name="folder" size={22} /><p>{loading ? 'Loading your workspace...' : 'A blank canvas. Your projects will live here.'}</p></div>}</nav>
      <div className="sidebar-import"><UploadButton kind="project JSON" accept=".json,application/json" disabled={disabled} variant="sidebar-quiet" onFiles={(files) => workspace.importProject(files[0])}>Load project JSON</UploadButton><p>Bring back a saved edit.</p></div>
      <div className="sidebar-bottom"><div className="sidebar-studio-note"><span>Built for the edit.</span><span>Made to stay local.</span></div><ToolStatus health={workspace.health} error={workspace.healthError} disabled={disabled} onReconnect={workspace.reconnect} /><div className="sidebar-version">STORYCUT STUDIO<span>V.01</span></div></div>
    </aside>

    <main className="workspace" id="workspace">
      <header className="workspace-topbar"><div className="workspace-breadcrumb"><button type="button" className="mobile-menu icon-button" aria-label="Open projects menu" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(true)}><Icon name="menu" /></button><span>WORKSPACE</span><span className="breadcrumb-slash">/</span><span>{project ? 'Project editor' : 'Your editing room'}</span></div><div className="topbar-right">{busy ? <span className="busy-indicator" role="status"><span className="spinner" />{busy}</span> : <span className="local-workspace"><Icon name="folder" size={13} />Files stay on this machine</span>}<span className="user-monogram" aria-label="Local workspace">SC</span></div></header>
      <div className="workspace-content">
        {workspace.error && workspace.error !== workspace.saveError && <div className="error-banner" role="alert"><Icon name="alert" /><span>{workspace.error}</span><Button icon="refresh" className="button-small" disabled={disabled} onClick={workspace.reconnect}>Reconnect</Button><IconButton icon="close" label="Dismiss error" onClick={workspace.dismissError} /></div>}
        {workspace.notice && <div className="notice-banner" role="status"><Icon name="check" size={17} /><span>{workspace.notice}</span><IconButton icon="close" label="Dismiss notification" onClick={workspace.dismissNotice} /></div>}
        {workspace.saveState === 'error' && <div className="error-banner" role="alert"><Icon name="alert" /><span><strong>Your latest edits are not saved.</strong> {workspace.saveError}</span><Button icon="save" className="button-small" disabled={disabled} onClick={workspace.saveNow}>Retry save</Button></div>}

        {project ? <>
          <div className="project-header"><div className="project-title-group"><span className="eyebrow">THE EDITING ROOM</span><ProjectName key={project.id} name={project.name} disabled={disabled} onChange={(name) => workspace.editProject((value) => ({ ...value, name }))} /><div className="project-subline"><SaveIndicator state={workspace.saveState} savedAt={workspace.savedAt} /><span className="project-subline-rule" /><span className="project-id mono">PROJECT / {project.id.slice(0, 8)}</span></div></div>
            <div className="project-actions"><Button icon="save" className="button-small" disabled={disabled} onClick={workspace.saveNow}>Save</Button><Button icon="download" className="button-small" disabled={disabled} onClick={workspace.downloadJson}>Export JSON</Button><Button icon="arrow" variant="primary" disabled={disabled || !canRender} onClick={startRender}>{activeJob ? 'Rendering' : 'Render film'}</Button></div>
          </div>
          <div className="workbench-grid"><div className="workspace-main"><SourcePreview {...editorProps} /><div className="editor-tabs" role="tablist" aria-label="Editing sections">{tabs.map((item, index) => <button type="button" role="tab" key={item.id} id={`tab-${item.id}`} aria-selected={tab === item.id} aria-controls={`panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1} className={tab === item.id ? 'active' : ''} onClick={() => setTab(item.id)} onKeyDown={(event) => {
            let next;
            if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
            if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
            if (event.key === 'Home') next = 0;
            if (event.key === 'End') next = tabs.length - 1;
            if (next !== undefined) { event.preventDefault(); setTab(tabs[next].id); event.currentTarget.parentElement.querySelectorAll('[role="tab"]')[next].focus(); }
          }}><Icon name={item.icon} size={16} /><span>{item.label}</span>{item.id === 'sequence' && <span className="tab-count" aria-hidden="true">{project.clips.length}</span>}</button>)}</div>
            <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex="0" className="editor-tabpanel">
              {tab === 'sequence' && <SequenceEditor {...editorProps} onRemoveClip={setRemoveClip} />}
              {tab === 'subtitles' && <SubtitleEditor {...editorProps} />}
              {tab === 'audio' && <AudioEditor {...editorProps} />}
              {tab === 'branding' && <BrandingEditor {...editorProps} />}
              {tab === 'render' && <RenderEditor {...editorProps} job={workspace.job} jobId={workspace.jobId} jobError={workspace.jobError} jobMissing={workspace.jobMissing} log={workspace.log} logError={workspace.logError} onRender={startRender} onCancel={workspace.cancelRender} onRetry={workspace.retryJob} canRender={canRender} />}
            </div></div>
            <aside className="workspace-aside" aria-label="Assembly summary and original audio"><AssemblySummary project={project} edit={workspace.editProject} disabled={disabled} job={workspace.job} jobId={workspace.jobId} jobMissing={workspace.jobMissing} onViewRender={() => setTab('render')} missingTools={missingTools} issues={issues} /></aside>
          </div>
          <footer className="workspace-footer"><span><span className="footer-dot" />A precise place for the creative work.</span><span>30 fps / 48 kHz / local rendering</span></footer>
        </> : <Welcome onCreate={openCreate} onImport={workspace.importProject} disabled={disabled} loading={loading} />}
      </div>
    </main>

    {createOpen && <Modal title="Start a new story" description="Give your project a name. You can change it at any time." onClose={closeCreate}><form onSubmit={async (event) => { event.preventDefault(); if (!newName.trim()) return; const value = await workspace.createProject(newName); if (value) closeCreate(); }}><label className="text-field"><span className="field-label">Project name</span><input type="text" data-autofocus required maxLength="120" placeholder="Name your film" value={newName} disabled={Boolean(busy)} onChange={(event) => setNewName(event.target.value)} /></label>{workspace.error && <p className="inline-error" role="alert">{workspace.error}</p>}<div className="modal-actions"><Button disabled={Boolean(busy)} onClick={closeCreate}>Cancel</Button><Button type="submit" icon="arrow" variant="primary" disabled={Boolean(busy) || !newName.trim()}>{busy ? 'Creating...' : 'Create project'}</Button></div></form></Modal>}
    {removeClip && project && <Modal title="Remove this clip?" description={`The source file stays in the media bin. ${project.sounds.filter((sound) => sound.clipId === removeClip.id).length} attached sound placements will also be removed. Subtitle times stay absolute; review them after changing the sequence.`} onClose={closeRemove}><div className="remove-preview"><Icon name="film" size={20} /><strong>{assetFor(project, removeClip.assetId)?.originalName || 'Missing source'}</strong></div><div className="modal-actions"><Button disabled={disabled} onClick={closeRemove}>Keep clip</Button><Button icon="trash" variant="danger" disabled={disabled} onClick={() => { workspace.editProject((value) => ({ ...value, clips: value.clips.filter((clip) => clip.id !== removeClip.id), sounds: value.sounds.filter((sound) => sound.clipId !== removeClip.id) })); closeRemove(); }}>Remove clip</Button></div></Modal>}
  </div>;
}
