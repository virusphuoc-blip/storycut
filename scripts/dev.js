import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const children = [];
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  process.exitCode = code;
}

function launch(args, onOutput) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    stdio: onOutput ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    env: { ...process.env, NODE_ENV: 'development' },
  });
  children.push(child);
  if (onOutput) {
    child.stdout.on('data', (chunk) => { process.stdout.write(chunk); onOutput(chunk.toString()); });
    child.stderr.pipe(process.stderr);
  }
  child.on('error', (error) => { console.error(error.message); stop(1); });
  child.on('exit', (code) => { if (!stopping) stop(code ?? 1); });
}

console.log(`Storycut: editor http://127.0.0.1:5173 | local API http://127.0.0.1:${process.env.PORT || 3001}`);
const watchPaths = ['win32', 'darwin'].includes(process.platform) ? ['--watch-path=server', '--watch-path=shared'] : [];
let apiOutput = '';
let editorStarted = false;
launch(['--watch', ...watchPaths, 'server/index.js'], (output) => {
  apiOutput = (apiOutput + output).slice(-2000);
  if (!editorStarted && apiOutput.includes('Storycut API ready at')) {
    editorStarted = true;
    launch(['node_modules/vite/bin/vite.js', '--open']);
  }
});
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
