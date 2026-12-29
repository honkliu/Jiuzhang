// Checks the music page against the running local Vite server; no login or backend is needed.
// node tests/musicPage.browser.cjs [http://localhost]
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const origin = (process.argv[2] ?? 'http://localhost').replace(/\/$/, '');
const fields = [
  ['title', 'title'], ['trackNumber', 'trackNumber'], ['performer', null], ['tags', null], ['directory', 'directory'],
].map(([key, role]) => ({
  key,
  role,
  labels: { zh: key, en: key },
  type: key === 'tags' ? 'tags' : 'text',
  primary: key === 'title',
  searchable: key !== 'trackNumber',
  filterable: key === 'tags',
}));

// Album 0 is one file split by a CUE sheet, album 1 has separate files, album 30 is on page two.
const songCounts = [3, 2, 25, ...Array(42).fill(4)];
const records = songCounts.flatMap((count, album) => Array.from({ length: count }, (_, index) => ({
  id: `${album}-${index}`,
  data: {
    title: `Song ${album}-${index + 1}`,
    trackNumber: String(index + 1),
    performer: album === 30 ? 'Erhu' : 'Piano',
    tags: album % 2 ? ['Jazz'] : [],
    directory: `Album ${album}`,
  },
  playback: {
    relativeAudioPath: `Album ${album}/${index}.wav`,
    ...(album === 0 ? { startSeconds: index, endSeconds: index + 1 } : {}),
  },
})));

function silentWav(seconds) {
  const size = 8000 * seconds;
  const wav = Buffer.alloc(44 + size, 128);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + size, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  return `data:audio/wav;base64,${wav.toString('base64')}`;
}
const audio = { 0: silentWav(3), 1: silentWav(1) };
const longAudio = silentWav(120);

// React must come from the URL the app itself uses, or the page gets a second copy of it.
const html = `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => type => type;
window.__vite_plugin_react_preamble_installed__ = true;
const source = await (await fetch('/src/components/Music/MusicPage.tsx')).text();
const react = source.match(/"([^"]*deps[/]react[.]js[^"]*)"/)[1];
const languagePath = source.match(/from "([^"]*LanguageContext[^"]*)"/)[1];
const [React, ReactDOM, music, language, skin] = await Promise.all([
  import(react), import(react.replace('react.js', 'react-dom_client.js')),
  import('/src/components/Music/MusicPage.tsx'), import(languagePath),
  import('/src/skins/SkinContext.tsx'), import('/src/index.css'),
]);
const h = React.default.createElement;
ReactDOM.default.createRoot(document.getElementById('root')).render(
  h(language.LanguageProvider, null, h(skin.SkinProvider, null, h(music.MusicPage))));
</script></body></html>`;

async function openPage(browser, width, height, mobile = false) {
  const context = await browser.newContext({
    viewport: { width, height }, locale: 'zh-CN', isMobile: mobile, hasTouch: mobile,
  });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (error) => page.errors.push(error.message));
  await page.route('**/src/components/Shared/AppHeader.tsx*', (route) => route.fulfill({
    contentType: 'application/javascript', body: 'export const AppHeader = () => null;',
  }));
  await page.route('**/api/music/catalog', (route) => route.fulfill({ json: { schema: { fields }, records } }));
  await page.route('**/api/music/records/*/playback-url', (route) => {
    const album = route.request().url().split('/').at(-2).split('-')[0];
    return route.fulfill({ json: { url: audio[album] ?? longAudio, expiresAt: '2099-01-01T00:00:00Z' } });
  });
  await page.route('**/__music_test', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await load(page);
  return page;
}

async function load(page) {
  await page.goto(`${origin}/__music_test`);
  await page.locator('.album').first().waitFor({ timeout: 60000 });
}

const album = (page, name) => page.locator(`.albums > .album .open[title="${name}"]`);
const song = (page, name) => page.locator(`.song[title^="${name} ·"]:not([inert] *)`);
const button = (page, name) => page.getByRole('button', { name, exact: true });
const nowPlaying = (page, title) => page.waitForFunction((expected) =>
  document.querySelector('[data-testid="music-current-title"]').textContent === expected
  && !document.querySelector('audio').paused, title, { timeout: 8000 });
const stopped = (page) => page.waitForFunction(() => document.querySelector('audio').paused, null, { timeout: 8000 });
const audioState = (page) => page.evaluate(() => {
  const { volume, muted, currentTime } = document.querySelector('audio');
  return { volume, muted, currentTime };
});

async function checkLayout(page, label) {
  const layout = await page.evaluate(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const albums = box('.albums');
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      vertical: document.documentElement.scrollHeight - innerHeight,
      visibleRows: albums.height / box('.album').height,
      gap: innerHeight - box('.player').bottom,
    };
  });
  assert.equal(layout.sideways, 0, `${label}: no sideways scrolling`);
  assert.equal(layout.vertical, 0, `${label}: the page fits the screen`);
  assert(Math.abs(layout.visibleRows - 20.6) < 0.05, `${label}: ${layout.visibleRows} rows visible`);
  assert(layout.gap >= 0, `${label}: player is on screen`);
}

async function checkComputer(browser) {
  const page = await openPage(browser, 1440, 900);
  await checkLayout(page, 'computer');

  await button(page, '播放').click();
  await nowPlaying(page, 'Song 0-1');
  await nowPlaying(page, 'Song 0-2');
  await nowPlaying(page, 'Song 0-3');
  await stopped(page);

  await button(page, '顺序播放').click();
  await album(page, 'Album 1').click();
  await song(page, 'Song 1-2').click();
  await nowPlaying(page, 'Song 1-2');
  await nowPlaying(page, 'Song 1-1');
  await button(page, '上一首').click();
  await nowPlaying(page, 'Song 1-2');

  await button(page, '专辑循环').click();
  await album(page, 'Album 0').click();
  await song(page, 'Song 0-2').click();
  await nowPlaying(page, 'Song 0-2');
  await page.evaluate(() => {
    window.positions = [];
    document.querySelector('audio').addEventListener('seeked', (event) => positions.push(event.target.currentTime));
  });
  await page.waitForFunction(() => window.positions.length >= 2, null, { timeout: 8000 });
  await nowPlaying(page, 'Song 0-2');
  assert((await page.evaluate(() => window.positions)).every((value) => value >= 1 && value < 1.5),
    'single loop returns to the start of the CUE segment');
  await button(page, '下一首').click();
  await nowPlaying(page, 'Song 0-3');

  assert.equal((await audioState(page)).volume, 0.8);
  await button(page, '音量').click();
  await page.getByRole('slider', { name: '音量' }).press('Home');
  assert.equal((await audioState(page)).volume, 0);
  await button(page, '取消静音').click();
  assert.equal((await audioState(page)).volume, 0.8);
  await page.getByRole('slider', { name: '音量' }).press('ArrowDown');
  await button(page, '静音').click();
  assert.equal((await audioState(page)).muted, true);
  await button(page, '取消静音').click();
  assert.deepEqual([(await audioState(page)).volume, (await audioState(page)).muted], [0.79, false]);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('audio').count(), 1);

  await load(page);
  assert.equal((await audioState(page)).volume, 0.79, 'volume survives a reload');
  await button(page, '单曲循环').waitFor();
  assert.deepEqual(page.errors, []);
  await page.context().close();
}

async function checkPhone(browser) {
  const page = await openPage(browser, 390, 844, true);
  await checkLayout(page, 'phone');
  assert.equal(await button(page, '音量').count(), 0);

  await album(page, 'Album 2').click();
  assert.equal(await album(page, 'Album 2').getAttribute('aria-expanded'), 'true');
  await checkLayout(page, 'phone with an open album');
  await song(page, 'Song 2-3').click();
  await nowPlaying(page, 'Song 2-3');
  await song(page, 'Song 2-3').click();
  await stopped(page);
  await song(page, 'Song 2-3').click();
  await nowPlaying(page, 'Song 2-3');
  const seek = await page.getByRole('slider').locator('xpath=../..').boundingBox();
  await page.touchscreen.tap(seek.x + seek.width / 2, seek.y + seek.height - 2);
  assert(Math.abs((await audioState(page)).currentTime - 60) < 3, 'tapping the progress line seeks');

  await album(page, 'Album 2').click();
  assert.equal(await page.locator('.albums > .song').count(), 0);
  const searchBox = page.getByRole('searchbox');
  await searchBox.fill('erhu');
  assert.equal(await page.locator('.albums > .album').count(), 1);
  assert.equal(await page.locator('.albums > .song').count(), 4, 'a performer match opens the album');
  await album(page, 'Album 30').click();
  assert.equal(await page.locator('.albums > .song').count(), 0);
  await album(page, 'Album 30').click();
  await song(page, 'Song 30-2').click();
  await nowPlaying(page, 'Song 30-2');
  await button(page, '清除搜索').click();
  await song(page, 'Song 30-2').waitFor();
  assert.equal(await page.locator('.pages [aria-current]').innerText(), '2');

  await searchBox.fill('Song 1-1');
  await page.locator('.now').click();
  assert.equal(await searchBox.inputValue(), '', 'going to the playing song clears a search that hides it');
  await song(page, 'Song 30-2').waitFor();

  await page.locator('.choose').click();
  await page.getByRole('menuitem', { name: 'Jazz' }).click();
  assert.equal(await album(page, 'Album 0').count(), 0);
  await page.locator('.category .clear').click();
  await album(page, 'Album 0').waitFor();
  assert.equal(await page.locator('audio').count(), 1);
  assert.deepEqual(page.errors, []);
  await page.context().close();
}

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    await checkComputer(browser);
    console.log('computer ok');
    await checkPhone(browser);
    console.log('phone ok');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
