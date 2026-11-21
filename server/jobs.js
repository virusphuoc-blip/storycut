import path from 'node:path';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { assertTools } from './config.js';
import { JOBS_DIR, ID_PATTERN, checkId, writeJsonAtomic, withProjectLock, validatedSnapshot, saveProject, fail } from './storage.js';
import { renderProject } from './renderer.js';

const jobs = new Map();
const queue = [];
const controllers = new Map();
const writes = new Map();
let processing = false;
export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(100);

export function publicJob(job) {
  const { workDirectory, outputDirectory, ...result } = job;
  return result;
}

function persist(job) {
  const snapshot = JSON.parse(JSON.stringify(job));
  const previous = writes.get(job.id) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => writeJsonAtomic(path.join(job.workDirectory, 'job.json'), snapshot));
  writes.set(job.id, next);
  next.catch((error) => console.error(`Could not save render ${job.id}: ${error.message}`));
  return next;
}

function update(job, changes) {
  const previous = Number.isFinite(job.progress) ? job.progress : 0;
  const proposed = Number(changes.progress ?? previous);
  Object.assign(job, changes, { progress: Math.min(100, Math.max(previous, Number.isFinite(proposed) ? proposed : previous)) });
  jobEvents.emit('update', publicJob(job));
  return persist(job);
}

export async function initializeJobs() {
  const entries = await fs.readdir(JOBS_DIR, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue;
    try {
      const workDirectory = path.join(JOBS_DIR, entry.name);
      const job = JSON.parse(await fs.readFile(path.join(workDirectory, 'job.json'), 'utf8'));
      job.workDirectory = workDirectory;
      job.progress = job.status === 'completed' ? 100 : Number(job.progress) || 0;
      if (['queued', 'running'].includes(job.status)) {
        job.status = 'failed';
        job.error = 'The app stopped before this render completed. Render the saved project again.';
        job.message = job.error;
        job.finishedAt = new Date().toISOString();
        await writeJsonAtomic(path.join(workDirectory, 'job.json'), job);
      }
      jobs.set(job.id, job);
    } catch (error) { console.error(`Cannot load render ${entry.name}: ${error.message}`); }
  }
}

export async function getJob(id) {
  checkId(id);
  const job = jobs.get(id);
  if (!job) throw fail('Render job was not found.', 404);
  return job;
}

export async function enqueueRender(projectId) {
  assertTools();
  return withProjectLock(projectId, async () => {
    const snapshot = await validatedSnapshot(projectId);
    const duplicate = [...jobs.values()].find((job) => job.projectId === projectId && ['queued', 'running'].includes(job.status));
    if (duplicate) throw fail('This project already has a queued or running render.', 409);
    const id = randomUUID();
    const workDirectory = path.join(JOBS_DIR, id);
    await fs.mkdir(workDirectory, { recursive: true });
    const job = {
      id, projectId, projectName: snapshot.name, status: 'queued', progress: 0,
      stage: 'Queued', message: 'Waiting for the local renderer',
      createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
      outputs: null, verification: null, logUrl: `/api/jobs/${id}/log`, workDirectory,
    };
    await writeJsonAtomic(path.join(workDirectory, 'timeline.json'), snapshot);
    await fs.writeFile(path.join(workDirectory, 'render.log'), 'Render queued.\n');
    await persist(job);
    jobs.set(id, job);
    snapshot.lastJobId = id;
    await saveProject(snapshot);
    queue.push(id);
    setImmediate(processQueue);
    return id;
  });
}

async function processQueue() {
  if (processing) return;
  processing = true;
  try {
    while (queue.length) {
      const job = jobs.get(queue.shift());
      if (!job || job.status !== 'queued') continue;
      const controller = new AbortController();
      controllers.set(job.id, controller);
      await update(job, { status: 'running', startedAt: new Date().toISOString(), stage: 'Starting', message: 'Preparing the immutable render timeline' });
      try {
        const result = await renderProject({ id: job.id, workDirectory: job.workDirectory, signal: controller.signal, update: (changes) => update(job, changes) });
        await update(job, { ...result, status: 'completed', progress: 100, stage: 'Complete', message: 'Both MP4 files passed audio timing verification.', finishedAt: new Date().toISOString() });
      } catch (error) {
        await fs.appendFile(path.join(job.workDirectory, 'render.log'), `\nRENDER ${controller.signal.aborted ? 'CANCELLED' : 'FAILED'}: ${error.message}\n`);
        await update(job, { status: controller.signal.aborted ? 'cancelled' : 'failed', stage: controller.signal.aborted ? 'Cancelled' : 'Failed', error: error.message, message: error.message, outputs: null, finishedAt: new Date().toISOString() });
      } finally { controllers.delete(job.id); }
    }
  } finally { processing = false; }
}

export async function cancelJob(id) {
  const job = await getJob(id);
  if (job.status === 'queued') await update(job, { status: 'cancelled', stage: 'Cancelled', message: 'Queued render cancelled.', finishedAt: new Date().toISOString() });
  else if (job.status === 'running') controllers.get(id)?.abort();
  return publicJob(job);
}

export async function stopJobs() {
  for (const controller of controllers.values()) controller.abort();
  for (const id of queue) {
    const job = jobs.get(id);
    if (job?.status === 'queued') await update(job, { status: 'cancelled', stage: 'Cancelled', message: 'App stopped before rendering started.', finishedAt: new Date().toISOString() });
  }
  await Promise.all([...writes.values()].map((promise) => promise.catch(() => {})));
}
