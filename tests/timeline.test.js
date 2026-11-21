import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline, defaultNarrationRegions } from '../shared/timeline.js';
import { parseSrt, subtitlesToAss } from '../server/media.js';

function film() {
  const assets = Array.from({ length: 39 }, (_, index) => ({ id: `asset-${index}`, kind: 'clip', duration: index === 38 ? 13.6 : 12.8, timebase: index % 2 ? '1/12288' : '1/90000' }));
  assets.push({ id: 'voice', kind: 'narration', duration: 500 }, { id: 'effect', kind: 'sound', duration: 0.4 });
  const clips = assets.filter((asset) => asset.kind === 'clip').map((asset, index) => ({ id: `clip-${index}`, assetId: asset.id, inPoint: 0, outPoint: asset.duration }));
  const subtitles = Array.from({ length: 51 }, (_, index) => ({ id: `sub-${index}`, start: 2 + index * 9.5, end: 4 + index * 9.5, text: `Narration line ${index + 1}` }));
  return {
    assets, clips, subtitles, settings: { originalVolume: 1 },
    narration: { assetId: 'voice', volume: 1, regions: defaultNarrationRegions(subtitles, 500) },
    sounds: Array.from({ length: 12 }, (_, index) => ({ id: `effect-${index}`, assetId: 'effect', clipId: `clip-${index * 3}`, offset: 1.025, volume: 0.8 })),
  };
}

test('39 clips, 51 narration lines, and 12 sounds share an exact 500-second clock', () => {
  const project = film();
  const timeline = buildTimeline(project);
  assert.deepEqual(timeline.errors, []);
  assert.equal(timeline.duration, 500);
  assert.equal(timeline.totalFrames, 15000);
  assert.equal(timeline.narration.length, 51);
  assert.equal(timeline.sounds.length, 12);
  for (let index = 1; index < 39; index++) {
    assert.equal(timeline.clips[index].startFrame, timeline.clips[index - 1].startFrame + timeline.clips[index - 1].durationFrames);
  }
  for (const sound of timeline.sounds) {
    const anchor = timeline.clips.find((clip) => clip.id === sound.clipId);
    assert.equal(sound.targetSample, anchor.startFrame * 1600 + 49200);
    assert.equal(sound.targetTime, sound.targetSample / 48000);
  }
  for (const region of timeline.narration) assert.equal(region.targetTime, project.subtitles.find((subtitle) => subtitle.id === region.subtitleId).start);
});

test('reordering and trimming move clip-anchored effects without timebase drift', () => {
  const project = film();
  project.clips.reverse();
  project.clips[0].inPoint = 0.123;
  const timeline = buildTimeline(project);
  const effect = timeline.sounds[0];
  const clip = timeline.clips.find((entry) => entry.id === effect.clipId);
  assert.equal(effect.targetSample, clip.startFrame * 1600 + 49200);
  assert.equal(timeline.clips[0].durationFrames, Math.round((13.6 - 0.123) * 30));
  assert.equal(timeline.totalFrames, timeline.clips.reduce((sum, entry) => sum + entry.durationFrames, 0));
});

test('invalid trims, anchors, regions, and overlong subtitles block rendering', () => {
  const project = film();
  project.clips[0].outPoint = -1;
  project.sounds[0].clipId = 'deleted';
  project.sounds[1].offset = 99;
  project.sounds[2].volume = 3;
  project.narration.regions[0].sourceOut = 20;
  project.subtitles[50].end = 700;
  const errors = buildTimeline(project).errors.join(' ');
  assert.match(errors, /trim end/);
  assert.match(errors, /existing clip anchor/);
  assert.match(errors, /offset must/);
  assert.match(errors, /volume/);
  assert.match(errors, /longer than its subtitle/);
  assert.match(errors, /beyond the video/);
});

test('a short narration file maps to the first subtitle, not time zero', () => {
  const subtitles = [{ id: 'a', start: 1, end: 3 }, { id: 'b', start: 6, end: 8 }];
  const regions = defaultNarrationRegions(subtitles, 0.5);
  assert.deepEqual(regions[0], { subtitleId: 'a', sourceIn: 0, sourceOut: 0.5, enabled: true });
  assert.equal(regions[1].enabled, false);
  assert.equal(regions[1].sourceIn, 0);
  assert.equal(regions[1].sourceOut, 0.5);
});

test('SRT parsing and ASS conversion retain timestamps and the required libass style', () => {
  const subtitles = parseSrt('\uFEFF1\r\n00:00:01,025 --> 00:00:03,000\r\nA <i>little</i> star\r\ncomes home.\r\n\r\n2\r\n00:00:06,000 --> 00:00:08,500\r\nGood night!\r\n');
  assert.equal(subtitles.length, 2);
  assert.equal(subtitles[0].start, 1.025);
  assert.equal(subtitles[1].end, 8.5);
  const ass = subtitlesToAss(subtitles);
  assert.match(ass, /PlayResX: 1920\nPlayResY: 1080/);
  assert.match(ass, /Default,DejaVu Sans,28/);
  assert.match(ass, /,-1,0,0,0,100,100,0,0,1,2,0,2,20,20,30,1/);
  assert.match(ass, /A little star\\Ncomes home\./);
  assert.match(ass, /0:00:06\.00,0:00:08\.50/);
});

test('malformed and backwards SRT cues are rejected', () => {
  assert.throws(() => parseSrt('not a subtitle'), /timestamp/);
  assert.throws(() => parseSrt('1\n00:00:03,000 --> 00:00:01,000\nBackwards'), /invalid interval/);
});
