import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { DATA_DIR, OUTPUT_DIR, PORT, ROOT, tools } from './config.js';
import { initializeStorage, TEMP_DIR, fail, createProject, listProjects, getProject, updateProject, addUploads, assetPath, importProject } from './storage.js';
import { initializeJobs, enqueueRender, getJob, publicJob, cancelJob, jobEvents, stopJobs } from './jobs.js';
import { slug } from './renderer.js';

export async function createApp() {
  await initializeStorage();
  await initializeJobs();
  const app = express();
  app.disable('x-powered-by');
  app.use((request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    // The app is loopback-only, and cross-site writes are rejected to protect local files.
    const host = (request.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return next(fail('Only localhost requests are allowed.', 403));
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.headers.origin) {
      const allowed = [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`, 'http://127.0.0.1:5173', 'http://localhost:5173'];
      if (!allowed.includes(request.headers.origin)) return next(fail('Cross-site requests are not allowed.', 403));
    }
    next();
  });
  app.use(express.json({ limit: '5mb' }));
  const upload = multer({ dest: TEMP_DIR, limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 128, fields: 8 } });
  const jsonUpload = multer({ dest: TEMP_DIR, limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 1 } });

  app.get('/api/health', (request, response) => response.json({ ok: tools.ffmpeg.available && tools.ffmpeg.libass && tools.ffprobe.available && tools.font.available, tools, dataDirectory: DATA_DIR, outputDirectory: OUTPUT_DIR }));
  app.get('/api/projects', async (request, response) => response.json({ projects: await listProjects() }));
  app.post('/api/projects', async (request, response) => response.status(201).json(await createProject(request.body?.name)));
  app.post('/api/projects/import', jsonUpload.single('file'), async (request, response) => {
    if (!request.file) throw fail('Choose a project JSON file.');
    try {
      let input;
      try { input = JSON.parse(await fs.readFile(request.file.path, 'utf8')); } catch { throw fail('The uploaded file is not valid JSON.'); }
      response.json(await importProject(input));
    } finally { await fs.rm(request.file.path, { force: true }); }
  });
  app.get('/api/projects/:id', async (request, response) => response.json(await getProject(request.params.id)));
  app.put('/api/projects/:id', async (request, response) => response.json(await updateProject(request.params.id, request.body)));
  app.get('/api/projects/:id/export', async (request, response) => {
    const project = await getProject(request.params.id);
    response.attachment(`${slug(project.name)}.json`).json(project);
  });
  app.post('/api/projects/:id/assets', upload.array('files', 128), async (request, response) => {
    try { response.json(await addUploads(request.params.id, request.body.kind, request.files)); }
    finally { await Promise.all((request.files || []).map((file) => fs.rm(file.path, { force: true }))); }
  });
  app.get('/api/projects/:id/assets/:assetId', async (request, response) => {
    const project = await getProject(request.params.id);
    const asset = project.assets.find((entry) => entry.id === request.params.assetId);
    if (!asset || asset.missing) throw fail('Source media was not found.', 404);
    response.sendFile(assetPath(project, asset));
  });
  app.post('/api/projects/:id/render', async (request, response) => response.status(202).json({ jobId: await enqueueRender(request.params.id) }));
  app.get('/api/jobs/:id', async (request, response) => response.json(publicJob(await getJob(request.params.id))));
  app.post('/api/jobs/:id/cancel', async (request, response) => response.json(await cancelJob(request.params.id)));
  app.get('/api/jobs/:id/log', async (request, response) => {
    const job = await getJob(request.params.id);
    response.type('text/plain').sendFile(path.join(job.workDirectory, 'render.log'));
  });
  app.get('/api/jobs/:id/download/:resolution', async (request, response) => {
    const job = await getJob(request.params.id);
    const output = job.outputs?.[request.params.resolution];
    if (job.status !== 'completed' || !output) throw fail('Only verified, completed renders can be downloaded.', 404);
    response.download(path.join(job.outputDirectory, output.filename), output.filename);
  });
  app.get('/api/jobs/:id/events', async (request, response) => {
    const job = await getJob(request.params.id);
    response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    response.flushHeaders();
    const send = (value) => response.write(`data: ${JSON.stringify(value)}\n\n`);
    send(publicJob(job));
    const listener = (value) => { if (value.id === job.id) send(value); };
    jobEvents.on('update', listener);
    const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 15000);
    request.on('close', () => { clearInterval(heartbeat); jobEvents.off('update', listener); });
  });
  app.use('/api', (request, response, next) => next(fail('API route was not found.', 404)));
  const dist = path.join(ROOT, 'dist');
  if (await fs.access(path.join(dist, 'index.html')).then(() => true, () => false)) {
    app.use(express.static(dist));
    app.get('/{*route}', (request, response) => response.sendFile(path.join(dist, 'index.html')));
  } else app.get('/', (request, response) => response.type('text').send('Storycut API is running. Start npm run dev and open http://127.0.0.1:5173.'));
  app.use((error, request, response, next) => {
    if (response.headersSent) return next(error);
    const status = error instanceof multer.MulterError ? 400 : error.status || 500;
    response.status(status).json({ error: error.message || 'Unexpected server error.', ...(error.details ? { details: error.details } : {}) });
  });
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await createApp();
  const server = app.listen(PORT, '127.0.0.1', () => {
    console.log(`Storycut API ready at http://127.0.0.1:${PORT}`);
    console.log(`Projects: ${DATA_DIR}\nOutputs: ${OUTPUT_DIR}`);
    if (!tools.ffmpeg.available || !tools.ffmpeg.libass) console.warn('ffmpeg/libass is unavailable; run npm run check for details.');
  });
  server.requestTimeout = 0;
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    await stopJobs();
    // An abort stops each ffmpeg child; allow its job failure state to be flushed.
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
