// One speed overlay per video spot: when a page keeps a second <video> in the
// same place (an ad, a preview, a double-buffered player, one left behind),
// only the video you're watching shows its overlay. Separate videos side by
// side keep one each. Local fake site, generated test media.
// Usage: npm run build && node tests/overlay-dedupe.mjs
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
const box = 'position:absolute;top:0;left:0;width:960px;height:540px';
const PAGES = {
  // Two videos stacked in one player, like an ad or a double-buffered stream.
  '/stacked': `<div class="html5-video-player" style="position:relative;width:960px;height:540px">
      <video id="a" src="/long.webm?a" style="${box}"></video>
      <video id="b" src="/long.webm?b" style="${box}"></video></div>`,
  // A leftover video that's invisible but still on the page.
  '/hidden': `<div style="position:relative;width:960px;height:540px">
      <video id="a" src="/long.webm?a" style="${box}"></video>
      <video id="b" src="/long.webm?b" style="${box};opacity:0"></video></div>`,
  // Two real videos side by side.
  '/side': `<video id="a" src="/long.webm?a" width="600" height="338"></video>
      <video id="b" src="/long.webm?b" width="600" height="338"></video>`,
};
const ext = resolve('dist');
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'bt-dedupe-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  viewport: { width: 1300, height: 800 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--autoplay-policy=no-user-gesture-required'],
});
await context.route(/^https:\/\/[a-z-]+\.example\//, (route) => {
  const url = new URL(route.request().url());
  if (url.pathname.endsWith('.webm')) return route.fulfill({ status: 200, contentType: 'video/webm', body: readFileSync(VIDEO) });
  return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><body style="margin:0">${PAGES[url.pathname] ?? ''}</body>` });
});

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};
/** Speeds shown by the overlays that are actually visible. */
const shown = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.bt-speed-controller')]
      .map((h) => h.shadowRoot.querySelector('.ctl'))
      .filter((c) => c && getComputedStyle(c).display !== 'none')
      .map((c) => c.querySelector('.speed').textContent),
  );
const play = (page, id, rate) =>
  page.evaluate(async ([id, rate]) => {
    const v = document.getElementById(id);
    await v.play();
    // after the extension's site-reset window (1.5 s), so the speed sticks
    if (rate) await new Promise((r) => setTimeout(() => r((v.playbackRate = rate)), 1700));
  }, [id, rate]);

try {
  const page = await context.newPage();

  // 1. Stacked: both loaded, B at another speed and paused, A playing.
  await page.goto('https://site.example/stacked');
  await play(page, 'b', 2.35);
  await page.evaluate(() => document.getElementById('b').pause());
  await play(page, 'a', 2.42);
  await page.waitForTimeout(800);
  let s = await shown(page);
  check('stacked videos: one overlay', s.length === 1, JSON.stringify(s));
  check('stacked videos: it shows the playing video', s[0]?.startsWith('2.42'), JSON.stringify(s));

  // The other one starts: the overlay follows it.
  await page.evaluate(() => document.getElementById('a').pause());
  await play(page, 'b', 1.7); // it starts at your remembered speed; give it its own
  await page.waitForTimeout(800);
  s = await shown(page);
  check('stacked videos: overlay follows the video that plays', s.length === 1 && s[0]?.startsWith('1.7'), JSON.stringify(s));

  // 2. An invisible leftover video gets no overlay.
  await page.goto('https://site.example/hidden');
  await play(page, 'b', 2.35);
  await play(page, 'a', 2.42);
  await page.waitForTimeout(800);
  s = await shown(page);
  check('invisible leftover video: no overlay of its own', s.length === 1 && s[0]?.startsWith('2.42'), JSON.stringify(s));

  // 3. Two separate videos side by side still get one each.
  await page.goto('https://site.example/side');
  await play(page, 'a');
  await play(page, 'b');
  await page.waitForTimeout(800);
  s = await shown(page);
  check('side-by-side videos: one overlay each', s.length === 2, JSON.stringify(s));
} finally {
  await context.close();
}
const failed = results.filter((x) => !x).length;
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
