// Using the speed overlay must never pause the video, on any player. Each page
// is a real web player (Plyr, Video.js, MediaElement, Clappr) or a custom one
// built the way many sites are (click/press/hover/key handlers in every phase).
// Every overlay action runs on every page; the video must keep playing.
// Usage: npm run build && node tests/players.mjs [page-name | https://real.site/page ...]
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

mkdirSync('test-results/fixtures', { recursive: true });
const VIDEO = 'test-results/fixtures/long.webm';
if (!existsSync(VIDEO)) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-t', '600',
    '-c:v', 'libvpx-vp9', '-b:v', '40k', '-deadline', 'realtime', '-cpu-used', '8', VIDEO]);
}
const CDN = 'https://cdnjs.cloudflare.com/ajax/libs';
const toggle = `const v = document.querySelector('video'); const t = () => (v.paused ? v.play() : v.pause());`;
const box = `<div id="p" tabindex="0" style="position:relative;width:960px;height:540px;background:#000">
  <video src="/long.webm" style="width:100%;height:100%" muted></video></div>`;
const guard = (on) => `const v = document.querySelector('video');
  const P = HTMLMediaElement.prototype, rate = Object.getOwnPropertyDescriptor(P, 'playbackRate'), time = Object.getOwnPropertyDescriptor(P, 'currentTime');
  window.__pageRate = 1; let lastSeek = -1e9;
  Object.defineProperty(${on}, 'playbackRate', { configurable: true, get() { return rate.get.call(this); }, set(r) { window.__pageRate = r; rate.set.call(this, r); } });
  Object.defineProperty(${on}, 'currentTime', { configurable: true, get() { return time.get.call(this); }, set(t) { lastSeek = performance.now(); time.set.call(this, t); } });
  v.addEventListener('ratechange', () => { if (Math.abs(rate.get.call(v) - window.__pageRate) > 1e-6) v.pause(); });
  v.addEventListener('seeking', () => { if (performance.now() - lastSeek > 1000) v.pause(); });`;
const PAGES = {
  plyr: `<link rel="stylesheet" href="${CDN}/plyr/3.7.8/plyr.min.css"><div style="width:960px">
    <video id="v" src="/long.webm" muted playsinline></video></div>
    <script src="${CDN}/plyr/3.7.8/plyr.min.js"></script><script>new Plyr('#v', { clickToPlay: true, keyboard: { focused: true, global: true } })</script>`,
  videojs: `<link rel="stylesheet" href="${CDN}/video.js/8.10.0/video-js.min.css">
    <video id="v" class="video-js" width="960" height="540" controls muted><source src="/long.webm" type="video/webm"></video>
    <script src="${CDN}/video.js/8.10.0/video.min.js"></script><script>videojs('v', { userActions: { hotkeys: true } })</script>`,
  mediaelement: `<link rel="stylesheet" href="${CDN}/mediaelement/7.0.7/mediaelementplayer.min.css">
    <video id="v" width="960" height="540" src="/long.webm" muted></video>
    <script src="${CDN}/mediaelement/7.0.7/mediaelement-and-player.min.js"></script><script>new MediaElementPlayer('v', { clickToPlayPause: true })</script>`,
  clappr: `<div id="p"></div><script src="https://cdn.jsdelivr.net/npm/@clappr/player@0.4.7/dist/clappr.min.js"></script>
    <script>new Clappr.Player({ source: '/long.webm', parentId: '#p', width: 960, height: 540, mute: true })</script>`,
  // Custom players: the same toggle wired the ways sites do it.
  'click-bubble': `${box}<script>${toggle} document.getElementById('p').addEventListener('click', t)</script>`,
  'click-capture': `${box}<script>${toggle} document.getElementById('p').addEventListener('click', t, true)</script>`,
  'doc-mousedown': `${box}<script>${toggle} document.addEventListener('mousedown', (e) => { if (e.target.closest?.('#p')) t(); }, true)</script>`,
  'window-pointerup': `${box}<script>${toggle} window.addEventListener('pointerup', (e) => { if (document.getElementById('p').contains(e.target)) t(); })</script>`,
  'keys-doc': `${box}<script>${toggle} document.addEventListener('keydown', (e) => { if (e.code === 'Space' || e.code === 'KeyK' || e.code === 'Enter') { e.preventDefault(); t(); } })</script>`,
  'keys-keyup': `${box}<script>${toggle} document.addEventListener('keyup', (e) => { if (['Space', 'KeyK', 'KeyS', 'KeyD', 'Enter'].includes(e.code)) t(); })</script>`,
  'hover-play': `${box}<script>${toggle} v.addEventListener('mouseleave', () => v.pause()); v.addEventListener('mouseenter', () => v.play())</script>`,
  'focus-out': `${box}<script>${toggle} document.getElementById('p').addEventListener('focusout', () => v.pause())</script>`,
  // Players that wrap speed and position to keep their own state, and pause
  // when either changes behind their back. Typing \`video.playbackRate = 2\` in
  // the console goes through the wrapper; the extension must too.
  'rate-guard': `${box}<script>${guard('v')}</script>`,
  'rate-guard-prototype': `${box}<script>${guard('HTMLMediaElement.prototype')}</script>`,
};
const only = process.argv.slice(2).filter((a) => !/^https?:/.test(a));
const sites = process.argv.slice(2).filter((a) => /^https?:/.test(a));
if (sites.length && !only.length) only.push('-'); // real sites only
const ext = resolve('dist');
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'bt-players-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--autoplay-policy=no-user-gesture-required'],
});
// USER_SETTINGS='{"forceSpeed":true,...}' runs with your own speed settings.
if (process.env.USER_SETTINGS) {
  let [sw] = context.serviceWorkers();
  sw ??= await context.waitForEvent('serviceworker');
  await sw.evaluate((s) => chrome.storage.sync.set({ speedController: JSON.parse(s) }), process.env.USER_SETTINGS);
}
await context.route(/^https:\/\/site\.example\//, (route) => {
  const url = new URL(route.request().url());
  if (url.pathname.endsWith('.webm')) return route.fulfill({ status: 200, contentType: 'video/webm', body: readFileSync(VIDEO) });
  return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><body style="margin:0;padding:20px">${PAGES[url.pathname.slice(1)] ?? ''}</body>` });
});

const ACTIONS = {
  'click +': async (page, o) => {
    await o.speed.hover();
    await o.ctl.locator('button[title="Faster"]').click();
  },
  'open panel, pick a speed, close': async (page, o) => {
    await o.speed.click();
    await o.ctl.locator('.chip', { hasText: '1.5×' }).click();
    await o.speed.click();
  },
  'drag the badge onto the video': async (page, o) => {
    const b = await o.speed.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + 200, b.y + 120, { steps: 8 });
    await page.mouse.move(b.x + 300, b.y + 250, { steps: 8 });
    await page.mouse.up();
  },
  'drag the slider out over the video': async (page, o) => {
    await o.speed.click();
    const s = await o.ctl.locator('input[type=range]').boundingBox();
    await page.mouse.move(s.x + 5, s.y + s.height / 2);
    await page.mouse.down();
    await page.mouse.move(s.x + s.width * 0.6, s.y + 150, { steps: 8 });
    await page.mouse.move(s.x + s.width * 0.6, s.y + 330, { steps: 8 });
    await page.mouse.up();
    await o.speed.click();
  },
  'type an exact speed': async (page, o) => {
    await o.speed.click();
    const input = o.ctl.locator('input[type=number]');
    await input.click();
    await input.press('ControlOrMeta+a');
    await input.pressSequentially('2.5');
    await input.press('Enter');
    await input.press('Space');
    await o.speed.click();
  },
  'scroll on the badge': async (page, o) => {
    await o.speed.hover();
    await page.mouse.wheel(0, -100);
    await page.mouse.wheel(0, 100);
  },
  'hover the overlay and leave': async (page, o) => {
    const v = await page.locator('video').first().boundingBox();
    await page.mouse.move(v.x + v.width / 2, v.y + v.height / 2);
    await o.speed.hover();
    await page.mouse.move(v.x + v.width / 2, v.y + v.height / 2, { steps: 5 });
  },
  'shortcut keys S and D': async (page) => {
    // Focus left in the overlay's number box would make these typing, not shortcuts.
    await page.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.blur());
    await page.keyboard.press('KeyD');
    await page.keyboard.press('KeyS');
  },
  'rewind and advance keys Z and X': async (page) => {
    await page.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.blur());
    await page.keyboard.press('KeyX');
    await page.keyboard.press('KeyZ');
  },
};

let failed = 0;
for (const name of [...Object.keys(PAGES), ...sites]) {
  const real = sites.includes(name);
  if (!real && only.length && !only.includes(name)) continue;
  const page = await context.newPage();
  await page.goto(real ? name : `https://site.example/${name}`, real ? { waitUntil: 'networkidle' } : undefined);
  if (real) await page.evaluate(() => document.querySelector('video')?.scrollIntoView({ block: 'center' }));
  try {
    await page.waitForFunction(() => {
      const v = document.querySelector('video');
      if (v && v.paused) v.play().catch(() => {});
      return v?.readyState >= 2;
    }, null, { timeout: 15000, polling: 500 });
  } catch {
    console.log(`${name}\n  ⚠️ player didn't load its video; skipped`);
    await page.close();
    continue;
  }
  const rows = [];
  for (const [label, act] of Object.entries(ACTIONS)) {
    // Fresh start: pointer away from the player, video playing.
    await page.mouse.move(1270, 790);
    await page.evaluate(() => document.querySelector('video').play());
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      window.__pauses = 0;
      const v = document.querySelector('video');
      if (!v.__counted) v.addEventListener('pause', () => window.__pauses++);
      v.__counted = true;
    });
    const host = page.locator('.bt-speed-controller').first();
    const o = { ctl: host.locator('.ctl'), speed: host.locator('.speed') };
    let err = '';
    try {
      await act(page, o);
    } catch (e) {
      err = e.message.split('\n')[0].slice(0, 80);
    }
    await page.waitForTimeout(500);
    const paused = await page.evaluate(() => window.__pauses > 0 || document.querySelector('video').paused);
    // Pages that track the speed themselves must agree with the video.
    const drift = await page.evaluate(() => {
      const v = document.querySelector('video');
      return window.__pageRate === undefined || Math.abs(window.__pageRate - v.playbackRate) < 1e-6 ? '' : `page thinks ${window.__pageRate}×, video plays ${v.playbackRate}×`;
    });
    const ok = !paused && !err && !drift;
    if (!ok) failed++;
    rows.push(`  ${ok ? '✅' : '❌'} ${label}${paused ? ' — PAUSED' : ''}${drift ? ` — ${drift}` : ''}${err ? ` — ${err}` : ''}`);
  }
  console.log(`${name}\n${rows.join('\n')}`);
  await page.close();
}
// Hover players must still learn the pointer left, when it really leaves.
if (!only.length || only.includes('hover-play')) {
  const page = await context.newPage();
  await page.goto('https://site.example/hover-play');
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
  const v = await page.locator('video').boundingBox();
  await page.mouse.move(v.x + v.width / 2, v.y + v.height / 2);
  await page.waitForTimeout(300);
  await page.locator('.bt-speed-controller .speed').hover();
  await page.mouse.move(v.x + v.width + 150, v.y + 20, { steps: 6 }); // off the overlay, off the player
  await page.waitForTimeout(400);
  const paused = await page.evaluate(() => document.querySelector('video').paused);
  console.log(`hover-play, leaving via the overlay\n  ${paused ? '✅' : '❌'} the page saw the pointer leave the video`);
  if (!paused) failed++;
  await page.close();
}
await context.close();
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
