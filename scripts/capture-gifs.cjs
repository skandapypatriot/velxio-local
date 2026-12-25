#!/usr/bin/env node
/*
 * Record the README GIFs for the unlocked (paywall-free) ESP32 examples.
 *
 * Every frame is a real screenshot of the running app:
 *   1. the example page loads with its circuit and sketch template,
 *   2. the script presses Run,
 *   3. the ESP32 compiles and boots in the simulator,
 *   4. the frames show the Serial Monitor and the LCD1602 working.
 *
 * Usage:
 *   node scripts/capture-gifs.cjs [baseUrl] [outDir] [--only=slug1,slug2]
 *
 * Defaults: http://127.0.0.1:3080  and  docs/gifs
 * Needs Playwright with Chromium and ffmpeg (or FFMPEG=/path/to/ffmpeg).
 * The ESP32 simulator needs the optional QEMU adapter files (see README).
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const BASE = (process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'http://127.0.0.1:3080').replace(/\/+$/, '');
const OUT = path.resolve(process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : path.join(__dirname, '..', 'docs', 'gifs'));
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').replace('--only=', '').split(',').filter(Boolean);

const DEMOS = [
  {
    slug: 'unlocked-esp32-blink',
    file: 'esp32-blink.gif',
    ready: /LED ON\s+- GPIO2/g,
    frames: 14,
    interval: 400,
  },
  {
    slug: 'unlocked-esp32-bme280-weather',
    file: 'esp32-bme280-temp-hum.gif',
    ready: /BME280\s+Temp:\s*[\d.]+\s*C/g,
    frames: 10,
    interval: 500,
  },
  {
    slug: 'unlocked-esp32-soil-moisture',
    file: 'esp32-soil-moisture.gif',
    ready: /Soil\s+ADC:\s*\d+/g,
    frames: 10,
    interval: 500,
  },
  {
    slug: 'unlocked-esp32-mq7-co',
    file: 'esp32-mq7-co.gif',
    ready: /MQ7\s+ADC:\s*\d+/g,
    frames: 10,
    interval: 500,
  },
  {
    slug: 'unlocked-esp32-ph',
    file: 'esp32-ph-meter.gif',
    ready: /pH\s+ADC:\s*\d+/g,
    frames: 10,
    interval: 500,
  },
  {
    slug: 'unlocked-esp32-line-tracker',
    file: 'esp32-line-tracker.gif',
    ready: /Line sensor D1:\s*(BLACK|WHITE)/g,
    frames: 10,
    interval: 500,
  },
  {
    slug: 'unlocked-esp32-water-flow',
    file: 'esp32-water-flow.gif',
    ready: /Flow:\s*[\d.]+\s+L\/min/g,
    frames: 12,
    interval: 600,
  },
];

function findFfmpeg() {
  const candidates = [process.env.FFMPEG, '/opt/freebuff/ffmpeg/bin/ffmpeg', 'ffmpeg'].filter(Boolean);
  for (const c of candidates) {
    if (c.includes('/') && !fs.existsSync(c)) continue;
    try {
      execFileSync(c, ['-version'], { stdio: 'ignore' });
      return c;
    } catch {
      /* try next */
    }
  }
  return null;
}

async function dismissDialogs(page) {
  let empty = 0;
  for (let round = 0; round < 15 && empty < 4; round++) {
    let clicked = false;
    for (const label of ['Got it', 'Cancel', 'Close']) {
      const btn = page.getByRole('button', { name: label, exact: true });
      if ((await btn.count()) && (await btn.first().isVisible().catch(() => false))) {
        await btn.first().click({ timeout: 2500 }).catch(() => {});
        clicked = true;
        await page.waitForTimeout(500);
        break;
      }
    }
    if (!clicked) {
      empty += 1;
      await page.waitForTimeout(350);
    } else {
      empty = 0;
    }
  }
}

function countMatches(text, re) {
  re.lastIndex = 0;
  let n = 0;
  while (re.exec(text) !== null) n += 1;
  re.lastIndex = 0;
  return n;
}

async function readSerial(page) {
  return page.locator('[data-testid="serial-panel"]').innerText().catch(() => '');
}

async function crashed(page, serialText) {
  if (/Guru Meditation|Cache disabled but cached memory access|crash detected/i.test(serialText)) return true;
  const toast = await page.locator('text=/ESP32 crash detected/i').first().isVisible().catch(() => false);
  return toast;
}

async function captureAttempt(page, demo, tmpDir) {
  await page.goto(`${BASE}/example/${demo.slug}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.add-component-btn', { timeout: 30000 });
  await dismissDialogs(page);
  await page.waitForTimeout(1500);
  await dismissDialogs(page);

  const serialBtn = page.locator('.canvas-serial-btn').first();
  if (await serialBtn.count()) await serialBtn.click().catch(() => {});
  await page.waitForTimeout(600);

  const frames = [];
  const shot = async (name) => {
    const file = path.join(tmpDir, name);
    await page.screenshot({ path: file });
    frames.push(file);
  };

  // Frame 0: example loaded, circuit and code template visible before Run.
  await shot('000-load.png');

  const run = page.locator('.tb-btn-run').first();
  if (!(await run.count())) return { ok: false, reason: 'no Run button' };
  await run.click({ force: true });

  const deadline = Date.now() + 120000;
  let serial = '';
  let readySince = 0;
  for (;;) {
    await page.waitForTimeout(500);
    serial = await readSerial(page);
    if (await crashed(page, serial)) return { ok: false, reason: 'boot crash (retry)' };
    if (countMatches(serial, demo.ready) >= 2) {
      if (!readySince) readySince = Date.now();
      if (Date.now() - readySince >= 400) break;
    } else {
      readySince = 0;
    }
    if (Date.now() > deadline) return { ok: false, reason: 'timeout waiting for output' };
  }

  // Frame 1: Run finished, first output lines already on screen.
  await shot('001-run.png');

  // Runtime frames: LED toggles, LCD and Serial Monitor update.
  for (let i = 2; i <= demo.frames; i++) {
    await page.waitForTimeout(demo.interval);
    serial = await readSerial(page);
    if (await crashed(page, serial)) return { ok: false, reason: 'crash while recording (retry)' };
    const name = `${String(i).padStart(3, '0')}-run.png`;
    await shot(name);
  }

  const lcd = await page.evaluate(() => {
    const el = document.querySelector('wokwi-lcd1602');
    if (!el || !el.characters) return '';
    return Array.from(el.characters).join('');
  });
  if (/wokwi-lcd1602/.test(demo.slug) || demo.slug !== 'unlocked-esp32-blink') {
    if (!lcd.replace(/\s+/g, '')) return { ok: false, reason: 'LCD stayed empty (retry)' };
  }
  return { ok: true, frames, lcd: lcd.trim() };
}

function encodeGif(ffmpeg, frames, demo, outFile) {
  const listFile = path.join(path.dirname(frames[0]), 'frames.txt');
  const lines = [];
  frames.forEach((file, i) => {
    const seconds = i === 0 ? 1.6 : i === 1 ? 0.9 : demo.interval / 1000;
    lines.push(`file '${file.replace(/'/g, "'\\''")}'`);
    lines.push(`duration ${seconds}`);
  });
  lines.push(`file '${frames[frames.length - 1].replace(/'/g, "'\\''")}'`);
  fs.writeFileSync(listFile, lines.join('\n') + '\n');

  const vf =
    'scale=1200:-1:flags=lanczos,split[s0][s1];' +
    '[s0]palettegen=max_colors=160:stats_mode=diff[p];' +
    '[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle';
  execFileSync(
    ffmpeg,
    ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-vf', vf, '-loop', '0', outFile],
    { stdio: 'inherit' }
  );
}

(async () => {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) {
    console.error('[gifs] ffmpeg not found. Set FFMPEG=/path/to/ffmpeg.');
    process.exit(1);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const demos = ONLY.length ? DEMOS.filter((d) => ONLY.includes(d.slug)) : DEMOS;

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);

  let failed = 0;
  for (const demo of demos) {
    const outFile = path.join(OUT, demo.file);
    const workRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'velxio-gif-'));
    let done = false;
    for (let attempt = 1; attempt <= 25 && !done; attempt++) {
      // QEMU boot is occasionally flaky on a busy host: reload and run again.
      const tmpDir = path.join(workRoot, `attempt-${attempt}`);
      fs.mkdirSync(tmpDir, { recursive: true });
      let result;
      try {
        result = await captureAttempt(page, demo, tmpDir);
      } catch (err) {
        result = { ok: false, reason: `error: ${String(err.message || err).slice(0, 120)}` };
      }
      if (result.ok) {
        encodeGif(ffmpeg, result.frames, demo, outFile);
        const kb = Math.round(fs.statSync(outFile).size / 1024);
        console.log(`[gifs] ${demo.file}: ${kb} KB, ${result.frames.length} frames, LCD="${result.lcd.replace(/\s+/g, ' ')}"`);
        done = true;
      } else {
        console.log(`[gifs] ${demo.slug} attempt ${attempt}: ${result.reason}`);
      }
    }
    fs.rmSync(workRoot, { recursive: true, force: true });
    if (!done) {
      console.error(`[gifs] FAILED ${demo.slug}`);
      failed += 1;
    }
  }

  await browser.close();
  process.exit(failed ? 1 : 0);
})();
