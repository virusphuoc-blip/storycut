import { useCallback, useEffect, useRef, useState } from 'react';
import { exportProject, readLog, request } from '../lib/api.js';
import { editableProject, renderIssues, withTimeline } from '../lib/project.js';

const terminal = new Set(['completed', 'failed', 'cancelled']);
const projectPath = (id) => `/api/projects/${encodeURIComponent(id)}`;

export function useWorkspace() {
  const [project, setProject] = useState(null);
  const [projects, setProjects] = useState([]);
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saveState, setSaveState] = useState('saved');
  const [saveError, setSaveError] = useState('');
  const [savedAt, setSavedAt] = useState(null);
  const [jobId, setJobId] = useState(null);
  const [job, setJob] = useState(null);
  const [jobError, setJobError] = useState('');
  const [jobMissing, setJobMissing] = useState(false);
  const [jobRetry, setJobRetry] = useState(0);
  const [log, setLog] = useState('');
  const [logError, setLogError] = useState('');
  const [reload, setReload] = useState(0);
  const projectRef = useRef(null);
  const revisionRef = useRef(0);
  const savedRevisionRef = useRef(0);
  const timerRef = useRef(null);
  const saveTailRef = useRef(Promise.resolve());
  const busyRef = useRef(false);

  const updateSummary = useCallback((value) => {
    const summary = { id: value.id, name: value.name, updatedAt: value.updatedAt, duration: value.timeline?.duration || 0, lastJobId: value.lastJobId };
    setProjects((previous) => [summary, ...previous.filter((item) => item.id !== value.id)]
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))));
  }, []);

  const installProject = useCallback((value) => {
    const next = withTimeline(value);
    projectRef.current = next;
    revisionRef.current = 0;
    savedRevisionRef.current = 0;
    setProject(next);
    setSaveState('saved');
    setSaveError('');
    setSavedAt(next.updatedAt);
    setJobId(next.lastJobId || null);
    updateSummary(next);
    try { localStorage.setItem('storycut-project', next.id); } catch { /* Storage can be disabled. */ }
    return next;
  }, [updateSummary]);

  const flushSave = useCallback(() => {
    window.clearTimeout(timerRef.current);
    // Snapshot each revision and serialize PUTs. A stale response cannot replace newer edits.
    const pending = saveTailRef.current.catch(() => {}).then(async () => {
      while (projectRef.current && savedRevisionRef.current < revisionRef.current) {
        const snapshot = projectRef.current;
        const revision = revisionRef.current;
        setSaveState('saving');
        setSaveError('');
        let canonical;
        try {
          canonical = await request(projectPath(snapshot.id), { method: 'PUT', json: editableProject(snapshot) });
        } catch (failure) {
          setSaveState('error');
          setSaveError(failure.message);
          throw failure;
        }
        if (projectRef.current?.id !== snapshot.id) return;
        savedRevisionRef.current = revision;
        updateSummary(canonical);
        setSavedAt(canonical.updatedAt);
        if (revisionRef.current === revision) {
          const next = withTimeline(canonical);
          projectRef.current = next;
          setProject(next);
          setSaveState('saved');
        } else {
          setSaveState('dirty');
        }
      }
    });
    saveTailRef.current = pending;
    return pending;
  }, [updateSummary]);

  const editProject = useCallback((updater) => {
    if (!projectRef.current || busyRef.current) return;
    const current = projectRef.current;
    const edited = updater(current);
    if (edited === current) return;
    const next = withTimeline({ ...edited, updatedAt: new Date().toISOString() });
    projectRef.current = next;
    revisionRef.current += 1;
    setProject(next);
    setSaveState('dirty');
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => { flushSave().catch(() => {}); }, 700);
  }, [flushSave]);

  const action = useCallback(async (label, operation) => {
    if (busyRef.current) return null;
    busyRef.current = true;
    setBusy(label);
    setError('');
    setNotice('');
    try {
      return await operation();
    } catch (failure) {
      setError(failure.message);
      return null;
    } finally {
      busyRef.current = false;
      setBusy('');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError('');
    request('/api/health', { signal: controller.signal }).then((value) => {
      if (alive) { setHealth(value); setHealthError(''); }
    }).catch((failure) => {
      if (alive && failure.name !== 'AbortError') { setHealth(null); setHealthError(failure.message); }
    });
    async function load() {
      try {
        const data = await request('/api/projects', { signal: controller.signal });
        if (!alive) return;
        setProjects(data.projects);
        let remembered;
        try { remembered = localStorage.getItem('storycut-project'); } catch { /* Storage is optional. */ }
        const selected = data.projects.find((item) => item.id === remembered) || data.projects[0];
        if (selected) {
          const value = await request(projectPath(selected.id), { signal: controller.signal });
          if (alive) installProject(value);
        }
      } catch (failure) {
        if (alive && failure.name !== 'AbortError') setError(failure.message);
      } finally {
        if (alive) setLoading(false);
      }
    }
    load();
    return () => { alive = false; controller.abort(); };
  }, [installProject, reload]);

  useEffect(() => {
    function warnUnsaved(event) {
      if (revisionRef.current > savedRevisionRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    }
    window.addEventListener('beforeunload', warnUnsaved);
    return () => {
      window.clearTimeout(timerRef.current);
      window.removeEventListener('beforeunload', warnUnsaved);
    };
  }, []);

  useEffect(() => {
    if (!jobId) { setJob(null); setLog(''); setJobError(''); setJobMissing(false); setLogError(''); return; }
    const controller = new AbortController();
    let alive = true;
    let timer;
    setJob(null);
    setLog('');
    setJobError('');
    setJobMissing(false);
    setLogError('');
    async function poll() {
      try {
        const next = await request(`/api/jobs/${encodeURIComponent(jobId)}`, { signal: controller.signal });
        if (!alive) return;
        setJob(next);
        setJobError('');
        setJobMissing(false);
        if (next.logUrl) {
          try {
            const text = await readLog(next.logUrl, controller.signal);
            if (alive) { setLog(text); setLogError(''); }
          } catch (failure) {
            if (alive && failure.name !== 'AbortError') setLogError(failure.message);
          }
        }
        if (alive && !terminal.has(next.status)) timer = window.setTimeout(poll, 1000);
      } catch (failure) {
        if (!alive || failure.name === 'AbortError') return;
        setJobError(failure.message);
        setJobMissing(failure.status === 404);
        if (failure.status !== 404) timer = window.setTimeout(poll, 1000);
      }
    }
    poll();
    return () => { alive = false; controller.abort(); window.clearTimeout(timer); };
  }, [jobId, jobRetry]);

  const createProject = (name) => action('Creating project', async () => {
    await flushSave();
    const value = await request('/api/projects', { method: 'POST', json: { name: name.trim() } });
    installProject(value);
    setNotice('Project created. Add your first clips to begin.');
    return value;
  });

  const selectProject = (id) => action('Opening project', async () => {
    if (id === projectRef.current?.id) return projectRef.current;
    await flushSave();
    return installProject(await request(projectPath(id)));
  });

  const uploadAssets = (kind, files) => action(`Uploading ${kind === 'sound' ? 'sounds' : kind}`, async () => {
    if (!projectRef.current || !files.length) return null;
    await flushSave();
    const data = new FormData();
    data.append('kind', kind);
    for (const file of files) data.append('files', file);
    const value = await request(`${projectPath(projectRef.current.id)}/assets`, { method: 'POST', body: data });
    installProject(value);
    setNotice(`${files.length} ${files.length === 1 ? 'file' : 'files'} imported. Media stays on this machine.`);
    return value;
  });

  const importProject = (file) => action('Importing project', async () => {
    if (!file) return null;
    await flushSave();
    const data = new FormData();
    data.append('file', file);
    const value = await request('/api/projects/import', { method: 'POST', body: data });
    installProject(value);
    setNotice(value.importWarnings?.length ? value.importWarnings.join(' ') : 'Project imported. Available media has been linked.');
    return value;
  });

  const saveNow = () => action('Saving project', async () => {
    await flushSave();
    setNotice('All changes saved.');
    return true;
  });

  const downloadJson = () => action('Exporting project', async () => {
    await flushSave();
    if (projectRef.current) await exportProject(projectRef.current.id, projectRef.current.name);
    setNotice('Project JSON exported. Media files are not embedded.');
    return true;
  });

  const renderProject = () => action('Starting render', async () => {
    await flushSave();
    const value = projectRef.current;
    if (!value?.clips.length) throw new Error('Add at least one clip before rendering.');
    const issues = renderIssues(value);
    if (issues.length) throw new Error(issues.join(' '));
    const result = await request(`${projectPath(value.id)}/render`, { method: 'POST' });
    const next = { ...value, lastJobId: result.jobId };
    projectRef.current = next;
    setProject(next);
    updateSummary(next);
    setJobId(result.jobId);
    setNotice('Render started from the saved project snapshot.');
    return result;
  });

  const cancelRender = () => action('Cancelling render', async () => {
    if (!jobId) return;
    await request(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
    setJob(await request(`/api/jobs/${encodeURIComponent(jobId)}`));
    setNotice('Cancellation requested.');
    return true;
  });

  return {
    project, projects, health, healthError, loading, busy, error, notice,
    saveState, saveError, savedAt, job, jobId, jobError, jobMissing, log, logError,
    editProject, createProject, selectProject, uploadAssets, importProject,
    saveNow, downloadJson, renderProject, cancelRender,
    retryJob: () => setJobRetry((value) => value + 1),
    dismissError: () => setError(''), dismissNotice: () => setNotice(''),
    reconnect: () => action('Reconnecting', async () => { await flushSave(); setReload((value) => value + 1); return true; }),
  };
}
