import { assertTools, tools, DATA_DIR, OUTPUT_DIR } from '../server/config.js';

console.log(JSON.stringify({ tools, dataDirectory: DATA_DIR, outputDirectory: OUTPUT_DIR }, null, 2));
try { assertTools(); console.log('ffmpeg, ffprobe, libass, and DejaVu Sans are ready.'); }
catch (error) { console.error(error.message); process.exitCode = 1; }
