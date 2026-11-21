import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { expect as browserExpect } from 'playwright/test';
import { DATA_DIR } from '../server/config.js';
import { probeMedia } from '../server/media.js';

const baseUrl = process.env.APP_URL || 'http://127.0.0.1:5173';
const materials = path.join(DATA_DIR, 'test-material');
const errors = [];
let browser;
let page;
const expect = browserExpect.configure({ timeout: 15000 });

async function saved() {
  await expect(page.locator('.save-indicator')).toHaveText('All changes saved');
  await expect(page.locator('.project-actions').getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
}

async function tab(name) { await page.getByRole('tab', { name, exact: true }).click(); }
async function upload(label, filenames, after) {
  await page.getByLabel(label, { exact: true }).first().setInputFiles(filenames.map((filename) => path.join(materials, filename)));
  if (after) await after();
  await saved();
}
async function soundTime(expected) {
  await tab('Audio layers');
  await expect(page.locator('.sound-placement').getByRole('spinbutton', { name: 'Absolute time', exact: true })).toHaveValue(String(expected));
}
async function clipOrder(expected) {
  await expect(page.locator('.clip-description strong')).toHaveText(expected);
}

try {
  await fs.access(path.join(materials, 'clip-1.mp4'));
  const reference = JSON.parse(await fs.readFile(path.join(materials, 'test-report.json'), 'utf8'));
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  await desktop.addInitScript((id) => {
    if (!localStorage.getItem('storycut-project')) localStorage.setItem('storycut-project', id);
  }, reference.projectId);
  page = await desktop.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel('Project name, editable')).toBeVisible();
  await tab('Render & verify');
  await expect(page.locator('.sync-table tbody tr')).toHaveCount(2);
  await expect(page.locator('.job-heading > strong')).toHaveText('100%');

  console.log('Browser test: create project and upload all five media types.');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Project name', { exact: true }).fill('Browser verified test');
  await dialog.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByLabel('Project name, editable')).toHaveValue('Browser verified test');
  await expect(page.locator('.project-actions').getByRole('button', { name: 'Render film', exact: true })).toBeDisabled();
  await upload('Upload clips', ['clip-1.mp4', 'clip-2.mp4', 'clip-3.mp4'], () => expect(page.locator('.clip-row')).toHaveCount(3));
  await clipOrder(['clip-1.mp4', 'clip-2.mp4', 'clip-3.mp4']);
  await expect(page.locator('.duration-readout')).toHaveText('00:15.00');
  await page.waitForFunction(() => document.querySelector('.video-stage video')?.videoWidth === 1280);
  await tab('Subtitles');
  await upload('Upload subtitles', ['subtitles.srt'], () => expect(page.locator('.subtitle-row')).toHaveCount(3));
  await tab('Audio layers');
  await upload('Upload narration', ['narration.wav'], () => expect(page.locator('.narration-row')).toHaveCount(3));
  await expect(page.locator('.narration-row').first().getByRole('checkbox')).toBeChecked();
  await expect(page.locator('.narration-row').first().getByRole('spinbutton', { name: 'Source in', exact: true })).toHaveValue('0');
  await expect(page.locator('.narration-row').first().getByRole('spinbutton', { name: 'Source out', exact: true })).toHaveValue('0.5');
  await upload('Upload sounds', ['sound.wav'], () => expect(page.locator('.sound-library-item')).toHaveCount(1));
  await page.locator('.sound-library-item').getByRole('button', { name: 'Place', exact: true }).click();
  await page.locator('.sound-placement').getByRole('combobox', { name: 'Anchor clip', exact: true }).selectOption({ label: '02 / clip-2.mp4' });
  await page.locator('.sound-placement').getByRole('spinbutton', { name: 'Clip offset', exact: true }).fill('1');
  const slider = page.getByRole('slider', { name: 'Effect 1 volume', exact: true });
  await slider.evaluate((element) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, '0.8');
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(slider).toHaveValue('0.8');
  await soundTime(6);
  await tab('Branding');
  await upload('Upload logo', ['logo.png'], () => expect(page.locator('.logo-preview img')).toBeVisible());
  await page.waitForFunction(() => document.querySelector('.logo-preview img')?.naturalWidth === 260);

  console.log('Browser test: trims, subtitle mapping, drag reorder, removal, and exact sound anchors.');
  await tab('Sequence');
  await page.locator('.trim-inspector').getByRole('spinbutton', { name: 'Source in', exact: true }).fill('0.2');
  await expect(page.locator('.duration-readout')).toHaveText('00:14.80');
  await soundTime(5.8);
  await tab('Sequence');
  await page.locator('.trim-inspector').getByRole('spinbutton', { name: 'Source in', exact: true }).fill('0');
  await page.getByRole('button', { name: 'Move clip 2 earlier', exact: true }).click();
  await clipOrder(['clip-2.mp4', 'clip-1.mp4', 'clip-3.mp4']);
  await soundTime(1);
  await tab('Sequence');
  await page.locator('.clip-row').first().locator('.drag-handle').dragTo(page.locator('.clip-row').nth(2));
  await clipOrder(['clip-1.mp4', 'clip-3.mp4', 'clip-2.mp4']);
  await soundTime(11);
  await tab('Sequence');
  await page.getByRole('button', { name: 'Remove clip 1', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove clip', exact: true }).click();
  await expect(page.locator('.clip-row')).toHaveCount(2);
  await expect(page.locator('.project-actions').getByRole('button', { name: 'Render film', exact: true })).toBeDisabled();
  await page.locator('.media-bin summary').click();
  await page.getByRole('button', { name: 'Add clip-1.mp4 to sequence', exact: true }).click();
  await page.getByRole('button', { name: 'Move clip 3 earlier', exact: true }).click();
  await page.getByRole('button', { name: 'Move clip 2 earlier', exact: true }).click();
  await clipOrder(['clip-1.mp4', 'clip-3.mp4', 'clip-2.mp4']);
  await tab('Subtitles');
  await page.locator('.subtitle-row').first().getByRole('spinbutton', { name: 'Start', exact: true }).fill('1.125');
  await tab('Audio layers');
  await expect(page.locator('.narration-row').first().locator('.target-badge')).toContainText('00:01.13');
  await expect(page.locator('.narration-row').first().getByRole('spinbutton', { name: 'Source out', exact: true })).toHaveValue('0.5');
  await tab('Subtitles');
  await page.locator('.subtitle-row').first().getByRole('spinbutton', { name: 'Start', exact: true }).fill('1');
  await page.getByLabel('Subtitle 1 text', { exact: true }).fill('A browser-verified little star.');
  await saved();

  console.log('Browser test: export/import JSON, reload, and start a verified render from the UI.');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON', exact: true }).click();
  const jsonDownload = await downloading;
  const jsonPath = path.join(materials, 'ui-project.json');
  await jsonDownload.saveAs(jsonPath);
  const project = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
  assert.equal(project.timeline.duration, 15);
  assert.equal(project.timeline.sounds[0].targetTime, 11);
  assert.equal(project.sounds[0].volume, 0.8);
  await page.locator('.sidebar').getByLabel('Upload project JSON', { exact: true }).setInputFiles(jsonPath);
  await expect(page.locator('.notice-banner')).toContainText('Project imported');
  await saved();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel('Project name, editable')).toHaveValue('Browser verified test');
  await expect(page.locator('.clip-row')).toHaveCount(3);
  await soundTime(11);
  await expect(page.getByRole('slider', { name: 'Effect 1 volume', exact: true })).toHaveValue('0.8');
  await saved();
  const rendering = page.waitForResponse((response) => response.url().endsWith(`/api/projects/${project.id}/render`) && response.request().method() === 'POST');
  await page.locator('.project-actions').getByRole('button', { name: 'Render film', exact: true }).click();
  const response = await rendering;
  assert.equal(response.status(), 202);
  const { jobId } = await response.json();
  await expect(page.locator('.job-completed')).toBeVisible({ timeout: 180000 });
  await expect(page.locator('.job-heading > strong')).toHaveText('100%');
  await expect(page.locator('.verification-heading .status-badge')).toHaveText('Passed');
  await expect(page.locator('.sync-table tbody tr')).toHaveCount(2);
  const job = await (await page.request.get(`${baseUrl}/api/jobs/${jobId}`)).json();
  assert.equal(job.verification.passed, true);
  for (const copy of Object.values(job.verification.copies)) {
    assert.equal(copy.passed, true);
    for (const event of copy.events) {
      assert.ok(Math.abs(event.deviationSeconds) <= 0.1);
      assert.ok(Math.abs(event.peakDeviationSeconds) <= 0.1);
    }
  }
  const downloadingVideo = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download', exact: true }).first().click();
  const videoDownload = await downloadingVideo;
  const videoPath = path.join(materials, 'ui-download-1080p.mp4');
  await videoDownload.saveAs(videoPath);
  const metadata = await probeMedia(videoPath);
  assert.equal(metadata.width, 1920);
  assert.equal(metadata.height, 1080);
  assert.equal(metadata.duration, 15);
  await page.getByRole('button', { name: '720p measurements', exact: true }).click();
  await expect(page.locator('.sync-table tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: '1080p measurements', exact: true }).click();
  await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
  await page.screenshot({ path: path.join(materials, 'ui-desktop-render.png'), fullPage: true, animations: 'disabled' });
  await tab('Sequence');
  await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
  await page.screenshot({ path: path.join(materials, 'ui-desktop-sequence.png'), fullPage: true, animations: 'disabled' });

  console.log('Browser test: mobile layout and project menu (390px viewport).');
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await mobile.addInitScript((id) => localStorage.setItem('storycut-project', id), project.id);
  const phone = await mobile.newPage();
  phone.on('pageerror', (error) => errors.push(error.message));
  await phone.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await expect(phone.getByLabel('Project name, editable')).toHaveValue('Browser verified test');
  await expect(phone.locator('.clip-row')).toHaveCount(3);
  await phone.waitForFunction(() => document.querySelector('.video-stage video')?.readyState >= 2);
  await phone.getByRole('button', { name: 'Open projects menu', exact: true }).click();
  await expect(phone.locator('.sidebar')).toHaveClass(/sidebar-open/);
  await phone.locator('.mobile-sidebar-close').click();
  await expect(phone.locator('.sidebar')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, -250, 0)');
  await phone.getByRole('tab', { name: 'Render & verify', exact: true }).click();
  await expect(phone.locator('.verification-heading .status-badge')).toHaveText('Passed');
  const sizing = await phone.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
  assert.ok(sizing.content <= sizing.viewport, `Mobile layout overflows: ${JSON.stringify(sizing)}`);
  await phone.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
  await phone.screenshot({ path: path.join(materials, 'ui-mobile-render.png'), fullPage: true, animations: 'disabled' });
  assert.deepEqual(errors, [], 'Browser JavaScript errors occurred.');
  await fs.writeFile(path.join(materials, 'ui-test-report.json'), JSON.stringify({ passed: true, checkedAt: new Date().toISOString(), projectId: project.id, jobId, desktop: '1440x1000', mobile: '390x844', overflow: sizing, uncaughtErrors: errors, verification: job.verification }, null, 2));
  console.log(`PASS: uploads, trim/reorder/remove, clip-relative SFX, narration mapping, autosave, JSON import/export, UI render/download/sync report, desktop and mobile.\nReport: ${path.join(materials, 'ui-test-report.json')}`);
} catch (error) {
  if (page) await page.screenshot({ path: path.join(materials, 'ui-failure.png'), fullPage: true }).catch(() => {});
  console.error(`UI SMOKE TEST FAILED: ${error.stack}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
