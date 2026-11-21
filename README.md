# Storycut

**A local video assembly studio for turning generated clips into finished videos.**

Storycut combines MP4 clips, subtitles, narration, sound effects, and a channel logo through a browser-based editor and a local ffmpeg pipeline. It is designed for children's films and other clip-based productions that would otherwise require hand-written ffmpeg scripts.

Media, projects, and renders stay on your computer. No database, cloud uploads, accounts, API keys, or paid services are required.

## Features

- **Timeline editor:** import multiple clips, drag or use arrow buttons to reorder, remove clips, trim source In/Out, and see the frame-accurate total duration.
- **Consistent video timing:** normalize mixed source timebases to `1/90000`, 1920x1080, 30 fps, and H.264 before concatenation.
- **Subtitle burning:** import/edit SRT lines and convert them to ASS with bundled DejaVu Sans, bold white text, black outline, and bottom-center alignment.
- **Logo overlay:** place a transparent PNG at the top-left, 130 pixels wide at `(20,20)` in the 1080p master.
- **Narration and sound mixing:** keep original clip audio, anchor narration regions to subtitle starts, and place effects at exact clip-relative offsets with independent volumes.
- **0.1s audio-sync validation:** inspect decoded audio from the finished MP4s, report measured starts and matched peaks, and reject late/early or unverified events instead of publishing a misleading pass.
- **Two exports:** H.264/CRF 20, AAC 128k stereo, MP4 fast-start, with both 1080p and 720p downloads.
- **Project persistence:** autosave, explicit save, JSON export/import, and an immutable timeline snapshot for each render.
- **Local progress and diagnostics:** render queue, cancellation, progress percentage, per-copy sync reports, and ffmpeg logs.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, Vite, plain CSS |
| Backend | Node.js ES modules, Express 5, Multer disk uploads |
| Media processing | ffmpeg and ffprobe child processes; no shell interpolation |
| Subtitle font | Bundled DejaVu Sans regular/bold TrueType fonts |
| Storage | Files on disk and JSON project/job metadata |
| Verification | Node.js audio waveform/envelope analysis, native Node tests, Playwright browser checks |

## Install And Run

Requirements: Windows and Node.js **22.12 or newer**. Open a terminal in this folder and run:

```sh
npm install
npm run dev
```

The second command starts the API, waits for it to be ready, then starts the editor and opens your browser at **http://127.0.0.1:5173**. The API listens on **127.0.0.1:3001**. Both bind to loopback, not your network interface. Ctrl+C stops them.

If PowerShell blocks `npm.ps1`, use the executable shims instead; no execution-policy changes are necessary:

```powershell
npm.cmd install
npm.cmd run dev
```

Installation needs an internet connection once. It includes ffmpeg/ffprobe fallbacks and the actual DejaVu Sans regular/bold TrueType fonts. An installed ffmpeg on PATH is preferred; rendering and editing do not upload anything or require internet access.

Check the local toolchain with `npm run check`. The ffmpeg build must include libass/the `subtitles` filter. DejaVu Sans is bundled and explicitly loaded for subtitle rendering; Noto Sans is not substituted.

## Assemble A Film

1. Click **New project** and enter a name.
2. In **Sequence**, import multiple MP4 files. Input order becomes clip order. Drag the handles or use the up/down buttons to reorder. Select a clip to trim its **Source in** and **Source out**. Removed sources stay in the media bin and can be added again.
3. In **Subtitles**, import one SRT file. Edit each line's start/end in seconds and its text. Importing another SRT replaces the existing rows.
4. In **Audio layers**, upload one WAV/MP3 narration file and review its source regions. Enable a region for each subtitle that should have narration. **Listen** previews that source region; its start is placed at the subtitle start, without changing playback speed.
5. Upload multiple sound effects, then click **Place** on each required sound. Choose its anchor clip, enter a **Clip offset**, and set volume. **Absolute time** also works: the editor derives the corresponding clip anchor and offset. Reordering/trimming clips recomputes these placements.
6. In **Branding**, upload a transparent PNG logo. The 1080p master scales it to 130 pixels wide and places it at `(20,20)`.
7. Review the total duration and **Before you render** validation messages. Click **Render film**. **Render & verify** shows stage, percent, log, timing measurements for both copies, and download links after verification passes.

Supported audio uploads: WAV, MP3, M4A, AAC, OGG, and FLAC. Video input is MP4; subtitle input is SRT; logo input is PNG. Uploaded effects are not mixed until placed. The same effect can have multiple independent placements.

The source monitor and audio players are **source previews**, not a live composited preview. The final downloads contain the subtitles, logo, and complete mix.

### Narration Mapping

For a narration file already timed like the SRT, initial source In/Out regions use the subtitle times. A short file ending before the first subtitle initially maps to that first line; the other regions remain disabled. Review these defaults before rendering.

For a continuous recording that is not already aligned, set each line's **Source in/out** to the actual spoken region. The app does not guess word boundaries, transcribe speech, stretch narration, or silently reposition lines. Each enabled region must fit its subtitle interval. Changing subtitle times moves its narration target without re-slicing your source region.

Subtitle times remain absolute when the video order changes. Sound effects remain clip-relative. The removal dialog warns when attached effects will also be removed.

## Timing And Rendering

The editor and backend share `shared/timeline.js`. At render start, the backend writes one immutable `data/jobs/<job-id>/timeline.json` snapshot. Every render stage uses that snapshot; subsequent editor changes cannot affect an in-progress render.

```text
clip duration frames = round((out - in) * 30)
clip start frames    = sum of previous clip duration frames
clip start seconds   = clip start frames / 30
sound target sample  = clip start frames * 1600 + round(offset * 48000)
voice target sample  = round(subtitle start * 48000)
```

The pipeline:

1. Normalize clips to 1920x1080, square pixels, 30 fps, H.264/yuv420p, and `video_track_timescale=90000`. Aspect ratio is preserved with padding. Audio is resampled to 48 kHz stereo and padded/trimmed to the exact clip frame duration. Original audio timestamp gaps are padded before trimming/rebasing, so intentionally delayed source audio stays delayed. Silent clips receive silence.
2. Concatenate the normalized clips in snapshot order. Intermediates are **MOV with PCM audio**, avoiding repeated AAC priming/padding across dozens of cuts.
3. Convert the edited subtitle rows to ASS with `PlayResX=1920`, `PlayResY=1080`, DejaVu Sans, size 28, bold white text, black outline, bottom-center alignment, and `MarginV=30`.
4. Prepare dry narration/effect references. Apply sample-count delays with `adelay=<samples>S:all=1`, and mix with original clip audio. Mixing uses small batches and float PCM, with normalization disabled so volume controls remain meaningful. A limiter uses latency compensation.
5. Burn subtitles, overlay the logo, and encode the master as H.264/CRF 20, 30 fps, AAC 128k stereo at 48 kHz, with MP4 fast-start.
6. Downscale the completed master to 1280x720, H.264/CRF 20, copying the same AAC audio. Captions and logo scale with the finished picture.
7. Validate dimensions, frame count, duration, fps, timebase, and audio format. Decode audio from **both exported MP4s** and verify sync before publishing downloads.

One render runs at a time. Additional projects queue. **Cancel render** stops the current ffmpeg child or cancels a queued job. An app restart marks interrupted jobs as failed; the saved project can be rendered again.

### Audio Verification

Verification does not just inspect requested delay arguments. It extracts the final encoded audio, reconstructs an independent expected background from original audio and the other dry sounds, isolates each event, and matches its waveform/envelope and onset context over a +/-1 second search window.

The report includes target/measured source starts, deviation, confidence, and corresponding expected/observed sound peaks. Start and matched-peak errors over **0.1 seconds** fail the render. Download links are only published when both copies pass.

An event target means the selected source begins there. Leading silence and the sound's internal peak offset are retained; expected peak time includes that offset. Trim narration's Source in when the spoken attack should begin immediately. The verifier matches a corresponding source peak rather than an arbitrary loudest cycle, which can change after AAC encoding.

Zero-volume events are explicitly marked **Muted**, not audibly verified. Silent, heavily masked/clipped, ambiguous/repeating, or stereo-phase-cancelled references fail closed with an explanation instead of claiming a pass. Confidence is a signal-match score, not a statistical guarantee. Reduce competing audio levels or provide a clearer/pre-trimmed source if verification cannot isolate it.

## Save And Resume

Edits autosave after a short delay; **Save** flushes pending edits. Wait for **All changes saved** before closing the tab. **Export JSON** flushes edits and downloads the complete project metadata. **Load project JSON** restores it and links its existing media.

JSON references media; it does **not** embed MP4/audio/PNG files. Keep `data/projects` with the JSON when backing up or moving a project. Missing sources are reported, never silently substituted. Closing the browser does not stop a render if the terminal remains running.

```text
data/projects/<project-id>/project.json  Project metadata and edit state
data/projects/<project-id>/assets/       Retained original uploads
data/jobs/<job-id>/timeline.json         Immutable render input
data/jobs/<job-id>/job.json              Status, verification, output references
data/jobs/<job-id>/render.log            Commands and ffmpeg output
data/jobs/<job-id>/                      Intermediate media and verification artifacts
output/<name>-<job-id>/                  Verified 1080p and 720p MP4 files
data/test-material/                     Generated test media and reports
```

Intermediates are retained for inspection and failure diagnosis. Allow several GB of free disk space for a 500-second film and its working files. Old `data/jobs/<job-id>` folders can be cleaned while the app is stopped, but removing a job removes its in-app history/download references. Its files in `output` remain on disk. Do not remove project assets needed to resume an edit.

## Tests

```sh
npm test
npm run build
npm run test:render
```

Stop `npm run dev` before `test:render`: that test starts its own local API against the same project folder. It generates its own materials, so no user files are needed:

- Three 5-second 1280x720 testsrc/sine clips, with mixed `1/12288` and `1/90000` timebases.
- The second clip's original audio starts 0.4s after its video; this offset must survive normalization and concatenation.
- Three SRT lines, an 880 Hz narration beep at 1.000s, a 1400 Hz effect at 6.000s, and a transparent test PNG.
- A project upload/save/export/import round trip and the complete render pipeline.
- Both exports checked for exactly 15 seconds/450 frames, 30 fps, `1/90000`, H.264, and stereo AAC.
- Pixel checks for all three subtitle lines, black outlines, no premature subtitle, and the top-left logo; independent frequency checks for both beeps and each clip's original audio.
- A deliberately faulty, actually encoded MP4 with its effect 0.250s late: verification must reject it.

After running `npm run test:render`, results are written to `data/test-material/test-report.json`; the rejected timing report is in `data/test-material/bad-sync-check/rejected-sync-report.json`. The generated **Verified 15-second test** project then appears in the editor. Test media and render outputs are intentionally excluded from this repository.

The 27 regression tests include a 39-clip/51-line/12-effect, 500-second timeline and full-rate 500-second/63-event audio verification. The full ffmpeg fixture is 15 seconds; a 500-second film was not video-encoded as part of that fixture.

With `npm run dev` running, the browser test uses installed Microsoft Edge:

```sh
npm run test:ui
```

It tests uploads, source trims, drag/arrow reorder, removal/re-addition, subtitle/narration mapping, effect anchors and volume, autosave, JSON import/export/reload, a UI-initiated render, download, both sync reports, and desktop/mobile layouts. Reports and screenshots are in `data/test-material`. It requires the material generated by `test:render`. Set `BROWSER_CHANNEL=chrome` to use installed Chrome instead.

## Optional Settings

Environment variables are optional; no `.env` file is required or automatically loaded. Set them before starting the app. Examples for PowerShell:

```powershell
$env:FFMPEG_PATH = 'C:\Tools\ffmpeg\bin\ffmpeg.exe'
$env:FFPROBE_PATH = 'C:\Tools\ffmpeg\bin\ffprobe.exe'
$env:OUTPUT_DIR = 'E:\Finished Videos'
npm.cmd run dev
```

Other settings: `DATA_DIR` changes the disk store; `PORT` changes the API port and Vite proxy; `RENDER_PRESET` changes the x264 speed preset (default `veryfast`, CRF stays 20). Generated data/output directories are excluded from file watchers on Windows.

For a production build, run `npm run build`, then `npm start`, and open **http://127.0.0.1:3001**. The Express server serves the built React editor. Only one backend should use a given data folder at a time.

Third-party ffmpeg and DejaVu fonts retain their respective licenses in the installed dependency packages.

## Ti&#7871;ng Vi&#7879;t

Storycut l&#224; studio l&#7855;p r&#225;p video ch&#7841;y tr&#234;n m&#225;y t&#237;nh, kh&#244;ng c&#7847;n d&#7883;ch v&#7909; &#273;&#225;m m&#226;y. B&#7841;n c&#243; th&#7875; s&#7855;p x&#7871;p/c&#7855;t clip, ghi ph&#7909; &#273;&#7873;, ch&#232;n logo, tr&#7897;n l&#7901;i thuy&#7871;t minh v&#224; hi&#7879;u &#7913;ng &#226;m thanh, ki&#7875;m tra &#273;&#7891;ng b&#7897; trong 0.1 gi&#226;y, v&#224; xu&#7845;t video 1080p/720p.

Ch&#7841;y `npm install`, sau &#273;&#243; `npm run dev`. T&#7841;o d&#7921; &#225;n, t&#7843;i clip/SRT/&#226;m thanh/logo, ch&#7881;nh timeline, r&#7891;i ch&#7885;n **Render film**. C&#225;c t&#7879;p c&#225; nh&#226;n v&#224; video xu&#7845;t ra &#273;&#432;&#7907;c l&#432;u c&#7909;c b&#7897;, kh&#244;ng &#273;&#432;a l&#234;n GitHub.
