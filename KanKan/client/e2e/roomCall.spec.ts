import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

/**
 * Room calls: anonymous WebRTC mesh signalled through /hub/room.
 * Chromium's fake camera/microphone provide real media so we can assert frames arrive.
 */

const USER_A = { email: 'shaol@shaol.com', password: '11111111' };
const USER_B = { email: 'laoliu@xjtu92', password: 'qqqqqqqq' };

const contexts: BrowserContext[] = [];

test.afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close().catch(() => undefined)));
});

async function signIn(browser: Browser, user: { email: string; password: string }): Promise<Page> {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();
  await page.goto('/login');
  await page.locator('input[name="email"]').fill(user.email);
  await page.locator('input[name="password"]').fill(user.password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/chats/);
  await page.locator('.MuiListItemButton-root').first().click();
  await expect(page.getByTestId('room-call-join')).toBeVisible();
  return page;
}

async function joinRoom(page: Page, roomId: string, token = '') {
  await page.getByTestId('room-call-room').fill(roomId);
  await page.getByTestId('room-call-token').fill(token);
  await page.getByTestId('room-call-join').click();
}

async function expectJoined(page: Page): Promise<string> {
  const callWindow = page.getByTestId('room-call-window');
  await expect(callWindow).toHaveAttribute('data-status', 'joined');
  return (await callWindow.getAttribute('data-room-id')) ?? '';
}

/** Remote tiles are connected, decoding real video frames and carrying a live audio track. */
async function expectRemoteMedia(page: Page, count: number) {
  const tiles = page.getByTestId('room-call-tile');
  await expect(tiles).toHaveCount(count);
  for (let i = 0; i < count; i++) {
    await expect(tiles.nth(i)).toHaveAttribute('data-connection-state', 'connected');
  }
  await expect
    .poll(() =>
      tiles.evaluateAll((elements) =>
        elements.every((element) => {
          const video = element.querySelector('video');
          const stream = video?.srcObject as MediaStream | null;
          return (
            !!video &&
            video.videoWidth > 0 &&
            video.currentTime > 0 &&
            !!stream?.getAudioTracks().some((track) => track.readyState === 'live')
          );
        }),
      ),
    )
    .toBe(true);
}

test('two users join the same room with a token and exchange live media', async ({ browser }) => {
  const a = await signIn(browser, USER_A);
  const b = await signIn(browser, USER_B);

  // Empty room id: a fresh one is generated and joined.
  await joinRoom(a, '', 'ab12');
  const roomId = await expectJoined(a);
  expect(roomId).toMatch(/^[a-z0-9]{6}$/);
  await expect(a.getByTestId('room-call-active')).toHaveText(roomId);
  await expect(a.getByTestId('room-call-window')).toHaveAttribute('data-creator', 'true');
  await expect(a.getByTestId('room-call-waiting')).toBeVisible();
  await expect(a.getByTestId('room-call-tile-self')).toHaveAttribute('data-video', 'on');

  // Upper case and separators (as when pasted) are cleaned up by the input boxes.
  await joinRoom(b, `${roomId.slice(0, 3).toUpperCase()}-${roomId.slice(3).toUpperCase()}`, 'A-B12');
  expect(await expectJoined(b)).toBe(roomId);
  await expect(b.getByTestId('room-call-window')).toHaveAttribute('data-creator', 'false');

  await expectRemoteMedia(a, 1);
  await expectRemoteMedia(b, 1);
  await expect(a.getByTestId('room-call-waiting')).toHaveCount(0);

  // The creator label travels through signalling.
  const bSeesA = b.getByTestId('room-call-tile').first();
  await expect(bSeesA).toContainText(/创建人|Creator/);
  await expect(a.getByTestId('room-call-tile').first()).not.toContainText(/创建人|Creator/);

  // Mute and camera-off propagate to the other side.
  await a.getByTestId('room-call-toggle-audio').click();
  await expect(bSeesA).toHaveAttribute('data-audio', 'off');
  await expect(bSeesA.getByTestId('tile-muted')).toBeVisible();
  await a.getByTestId('room-call-toggle-video').click();
  await expect(bSeesA).toHaveAttribute('data-video', 'off');
  await a.getByTestId('room-call-toggle-audio').click();
  await a.getByTestId('room-call-toggle-video').click();
  await expect(bSeesA).toHaveAttribute('data-audio', 'on');
  await expect(bSeesA).toHaveAttribute('data-video', 'on');

  // The call survives client-side navigation.
  await a.evaluate(() => {
    window.history.pushState({}, '', '/contacts');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await a.waitForURL(/\/contacts/);
  await expect(a.getByTestId('room-call-window')).toHaveAttribute('data-status', 'joined');
  await expectRemoteMedia(a, 1);

  // Leaving removes the tile on the other side.
  await b.getByTestId('room-call-leave').click();
  await expect(b.getByTestId('room-call-window')).toHaveCount(0);
  await expect(b.getByTestId('room-call-join')).toBeVisible();
  await expect(a.getByTestId('room-call-tile')).toHaveCount(0);
  await expect(a.getByTestId('room-call-waiting')).toBeVisible();
});

test('a wrong token is rejected and the user stays out of the room', async ({ browser }) => {
  const a = await signIn(browser, USER_A);
  const b = await signIn(browser, USER_B);

  await joinRoom(a, '', 'k9');
  const roomId = await expectJoined(a);

  await joinRoom(b, roomId, 'zz');
  await expect(b.getByTestId('room-call-error')).toBeVisible();
  await expect(b.getByTestId('room-call-window')).toHaveCount(0);
  await expect(b.getByTestId('room-call-join')).toBeEnabled();
  await expect(a.getByTestId('room-call-tile')).toHaveCount(0);

  // Same room, correct token: now it works.
  await joinRoom(b, roomId, 'k9');
  await expectJoined(b);
  await expectRemoteMedia(a, 1);
  await expectRemoteMedia(b, 1);
});

test('three participants form a full mesh and a closed tab leaves the room', async ({ browser }) => {
  const a = await signIn(browser, USER_A);
  const b = await signIn(browser, USER_B);
  const c = await signIn(browser, USER_A);

  await joinRoom(a, '');
  const roomId = await expectJoined(a);
  await joinRoom(b, roomId);
  await expectJoined(b);
  await joinRoom(c, roomId);
  await expectJoined(c);

  await expectRemoteMedia(a, 2);
  await expectRemoteMedia(b, 2);
  await expectRemoteMedia(c, 2);

  // Closing a tab (no explicit leave) is detected by the server.
  await c.context().close();
  await expect(a.getByTestId('room-call-tile')).toHaveCount(1);
  await expect(b.getByTestId('room-call-tile')).toHaveCount(1);
  await expectRemoteMedia(a, 1);
});

test('call chat is peer to peer, ephemeral and separate from KanKan chat', async ({ browser }) => {
  const a = await signIn(browser, USER_A);
  const b = await signIn(browser, USER_B);

  await joinRoom(a, '');
  const roomId = await expectJoined(a);

  // Alone in the room: nothing is sent.
  await a.getByTestId('room-chat-toggle').click();
  await expect(a.getByTestId('room-chat')).toBeVisible();
  await a.getByTestId('room-chat-input').fill('anyone?');
  await a.getByTestId('room-chat-input').press('Enter');
  await expect(a.getByTestId('room-chat-failed')).toBeVisible();
  await expect(a.getByTestId('room-chat-message')).toHaveCount(0);

  await joinRoom(b, roomId);
  await expectJoined(b);
  await expectRemoteMedia(a, 1);
  await expectRemoteMedia(b, 1);

  await a.getByTestId('room-chat-input').fill('hello from A');
  await a.getByTestId('room-chat-input').press('Enter');
  await expect(a.getByTestId('room-chat-input')).toHaveValue('');
  await expect(a.getByTestId('room-chat-message')).toHaveCount(1);
  await expect(a.getByTestId('room-chat-message').first()).toHaveAttribute('data-self', 'true');

  // B's chat panel is closed: an unread badge shows, opening it clears the badge.
  await expect(b.getByTestId('room-chat-unread')).toBeVisible();
  await b.getByTestId('room-chat-toggle').click();
  await expect(b.getByTestId('room-chat-unread')).toHaveCount(0);
  const received = b.getByTestId('room-chat-message');
  await expect(received).toHaveCount(1);
  await expect(received.first()).toHaveAttribute('data-self', 'false');
  await expect(received.first()).toContainText('hello from A');

  // Shift+Enter is a new line, Enter sends.
  await b.getByTestId('room-chat-input').fill('line 1');
  await b.getByTestId('room-chat-input').press('Shift+Enter');
  await b.getByTestId('room-chat-input').type('line 2');
  await b.getByTestId('room-chat-send').click();
  await expect(a.getByTestId('room-chat-message')).toHaveCount(2);
  await expect(a.getByTestId('room-chat-message').nth(1)).toContainText('line 1\nline 2');

  // Nothing leaks into the KanKan conversation.
  await expect(a.locator('body')).not.toContainText(/hello from A[\s\S]*hello from A/);

  // The messages are gone after leaving and joining again.
  await b.getByTestId('room-call-leave').click();
  await expect(b.getByTestId('room-call-window')).toHaveCount(0);
  await joinRoom(b, roomId);
  await expectJoined(b);
  await b.getByTestId('room-chat-toggle').click();
  await expect(b.getByTestId('room-chat-message')).toHaveCount(0);
});

test('layouts: equal grid, one large with thumbnails, single with the others hidden', async ({ browser }) => {
  const a = await signIn(browser, USER_A);
  const b = await signIn(browser, USER_B);
  const c = await signIn(browser, USER_A);

  await joinRoom(a, '');
  const roomId = await expectJoined(a);
  await joinRoom(b, roomId);
  await joinRoom(c, roomId);
  await expectJoined(b);
  await expectJoined(c);
  await expectRemoteMedia(a, 2);

  const stage = a.getByTestId('room-call-tiles');
  const remote = a.getByTestId('room-call-tile');
  const self = a.getByTestId('room-call-tile-self');
  await expect(stage).toHaveAttribute('data-layout', 'grid');
  await expect(a.locator('[data-role="grid"]')).toHaveCount(3);

  // Clicking a tile in the grid makes it the large one.
  const secondId = await remote.nth(1).getAttribute('data-peer-id');
  await remote.nth(1).click();
  await expect(stage).toHaveAttribute('data-layout', 'speaker');
  await expect(a.locator('[data-role="main"]')).toHaveAttribute('data-peer-id', secondId!);
  await expect(a.locator('[data-role="thumb"]')).toHaveCount(2);
  const [mainBox, thumbBox] = await Promise.all([
    a.locator('[data-role="main"]').boundingBox(),
    a.locator('[data-role="thumb"]').first().boundingBox(),
  ]);
  expect(mainBox!.width).toBeGreaterThan(thumbBox!.width * 1.5);

  // Clicking a thumbnail swaps it in.
  await self.click();
  await expect(self).toHaveAttribute('data-role', 'main');

  // Single: one visible, the others hidden but still playing (so still heard).
  await a.getByTestId('room-layout-solo').click();
  await expect(stage).toHaveAttribute('data-layout', 'solo');
  await expect(a.locator('[data-role="main"]')).toHaveCount(1);
  await expect(a.locator('[data-role="hidden"]')).toHaveCount(2);
  await expectRemoteMedia(a, 2);
  await expect
    .poll(() => remote.evaluateAll((els) => els.every((el) => !(el.querySelector('video') as HTMLVideoElement).paused)))
    .toBe(true);

  // Clicking the large one cycles to the next person.
  await a.locator('[data-role="main"]').click();
  await expect(self).toHaveAttribute('data-role', 'hidden');

  await a.getByTestId('room-layout-grid').click();
  await expect(a.locator('[data-role="grid"]')).toHaveCount(3);
});

/** Scroll bars anywhere in the call window (or the page) and tiles that are not whole 4:3 boxes inside the stage. */
const layoutProblems = (page: Page) =>
  page.evaluate(() => {
    const problems: string[] = [];
    const doc = document.scrollingElement!;
    if (doc.scrollWidth > doc.clientWidth) problems.push(`page scrolls sideways ${doc.scrollWidth}>${doc.clientWidth}`);
    const win = document.querySelector('[data-testid="room-call-window"]')!;
    for (const el of [win, ...win.querySelectorAll('*')]) {
      const style = getComputedStyle(el);
      if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1 && !el.closest('[data-testid="room-chat"]'))
        problems.push(`sideways scroll in ${el.getAttribute('data-testid') ?? el.className}`);
    }
    const stage = win.querySelector('[data-testid="room-call-tiles"]')!.getBoundingClientRect();
    for (const tile of win.querySelectorAll('[data-role="grid"]')) {
      const r = tile.getBoundingClientRect();
      if (Math.abs(r.width / r.height - 4 / 3) > 0.05) problems.push(`tile is ${Math.round(r.width)}x${Math.round(r.height)}, not 4:3`);
      if (r.left < stage.left - 1 || r.right > stage.right + 1 || r.top < stage.top - 1 || r.bottom > stage.bottom + 1) problems.push('tile outside the stage');
    }
    return problems;
  });

test('the call window resizes, and no layout scrolls sideways or crops faces', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await signIn(browser, USER_A);
  const b = await signIn(browser, USER_B);
  const c = await signIn(browser, USER_A);
  await a.evaluate(() => localStorage.removeItem('roomCallWindowSize'));

  await joinRoom(a, '');
  const roomId = await expectJoined(a);
  await joinRoom(b, roomId);
  await joinRoom(c, roomId);
  await expectJoined(b);
  await expectJoined(c);
  await expectRemoteMedia(a, 2);

  const callWindow = a.getByTestId('room-call-window');
  const box = async () => (await callWindow.boundingBox())!;

  // Every layout, with and without chat, in a normal, a narrow-and-tall and a small viewport.
  for (const [width, height] of [[1400, 900], [480, 1000], [400, 560]]) {
    await a.setViewportSize({ width, height });
    for (const expanded of [false, true]) {
      if (expanded) await a.getByTestId('room-call-expand').click();
      for (const layout of ['grid', 'speaker', 'solo'] as const) {
        await a.getByTestId(`room-layout-${layout}`).click();
        for (const chat of [false, true]) {
          if (chat) await a.getByTestId('room-chat-toggle').click();
          await expect.poll(() => layoutProblems(a), { message: `${width}x${height} ${expanded ? 'expanded' : 'window'} ${layout} chat=${chat}` }).toEqual([]);
          if (chat) await a.getByTestId('room-chat-toggle').click();
        }
      }
      if (expanded) await a.getByTestId('room-call-expand').click();
    }
  }

  // Narrow and tall: equal tiles stack in one column instead of being cut into strips.
  await a.setViewportSize({ width: 480, height: 1000 });
  await a.getByTestId('room-layout-grid').click();
  await a.getByTestId('room-call-expand').click();
  await expect(a.getByTestId('room-call-tiles')).toHaveAttribute('data-cols', '1');
  await a.getByTestId('room-call-expand').click();

  // Drag the top-left corner: the window grows up and left, stays inside the viewport, and keeps its minimum.
  await a.setViewportSize({ width: 1400, height: 900 });
  const start = await box();
  const corner = a.getByTestId('room-call-resize');
  const drag = async (dx: number, dy: number) => {
    const handle = (await corner.boundingBox())!;
    await a.mouse.move(handle.x + 4, handle.y + 4);
    await a.mouse.down();
    await a.mouse.move(handle.x + 4 + dx, handle.y + 4 + dy, { steps: 5 });
    await a.mouse.up();
  };
  await drag(-300, -200);
  const bigger = await box();
  expect(bigger.width).toBeCloseTo(start.width + 300, -1);
  expect(bigger.height).toBeCloseTo(start.height + 200, -1);
  expect(bigger.x + bigger.width).toBeCloseTo(start.x + start.width, 0);
  await expect.poll(() => layoutProblems(a)).toEqual([]);

  await drag(2000, 2000);
  const smallest = await box();
  expect(smallest.width).toBe(320);
  expect(smallest.height).toBe(300);
  await expect.poll(() => layoutProblems(a)).toEqual([]);

  await drag(-5000, -5000);
  const largest = await box();
  expect(largest.x).toBeGreaterThanOrEqual(15);
  expect(largest.y).toBeGreaterThanOrEqual(15);

  // The size is remembered for the next call.
  await drag(1400, 0);
  await drag(-150, 0);
  const kept = await box();
  await a.getByTestId('room-call-leave').click();
  await joinRoom(a, roomId);
  await expectJoined(a);
  const again = await box();
  expect(Math.round(again.width)).toBe(Math.round(kept.width));
  expect(Math.round(again.height)).toBe(Math.round(kept.height));

  // The left and top edges resize one way each.
  const edge = (await a.getByTestId('room-call-resize-left').boundingBox())!;
  await a.mouse.move(edge.x + 3, edge.y + edge.height / 2);
  await a.mouse.down();
  await a.mouse.move(edge.x + 3 - 50, edge.y + edge.height / 2 - 80, { steps: 3 });
  await a.mouse.up();
  const wider = await box();
  expect(wider.width).toBeCloseTo(again.width + 50, -1);
  expect(wider.height).toBe(again.height);
});

test('guests start and join a call on /square without an account or the KanKan app', async ({ browser }) => {
  const guest = async () => {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    const appRequests: string[] = [];
    page.on('request', (request) => {
      if (/\/src\/(App|appMain)\.tsx/.test(request.url())) appRequests.push(request.url());
    });
    return { page, appRequests };
  };

  const g1 = await guest();
  await g1.page.goto('/square');
  await g1.page.getByTestId('square-name').fill('Alice');
  await g1.page.getByTestId('square-token').fill('q7');
  await g1.page.getByTestId('square-join').click();
  const roomId = await expectJoined(g1.page);
  expect(roomId).toMatch(/^[a-z0-9]{6}$/);
  // The address bar is now the invite link, and the call fills the page.
  expect(new URL(g1.page.url()).search).toBe(`?room=${roomId}&token=q7`);
  const viewport = g1.page.viewportSize()!;
  const rect = (await g1.page.getByTestId('room-call-window').boundingBox())!;
  expect(rect.width).toBeGreaterThan(viewport.width - 60);
  expect(rect.height).toBeGreaterThan(viewport.height - 60);

  // A second guest opens the link: room and token are filled in.
  const g2 = await guest();
  await g2.page.goto(g1.page.url());
  await expect(g2.page.getByTestId('square-room')).toHaveValue(roomId);
  await expect(g2.page.getByTestId('square-token')).toHaveValue('q7');
  await g2.page.getByTestId('square-name').fill('Bob');
  await g2.page.getByTestId('square-join').click();
  expect(await expectJoined(g2.page)).toBe(roomId);

  // A signed-in KanKan user joins the same room from chat.
  const member = await signIn(browser, USER_A);
  await joinRoom(member, roomId, 'q7');
  await expectJoined(member);

  await expectRemoteMedia(g1.page, 2);
  await expectRemoteMedia(g2.page, 2);
  await expectRemoteMedia(member, 2);
  await expect(member.getByTestId('room-call-tile')).toContainText(['Alice', 'Bob']);
  expect(g1.appRequests).toEqual([]);
  expect(g2.appRequests).toEqual([]);

  // Leaving brings back the form.
  await g2.page.getByTestId('room-call-leave').click();
  await expect(g2.page.getByTestId('room-call-window')).toHaveCount(0);
  await expect(g2.page.getByTestId('square-join')).toBeEnabled();
  await expect(g1.page.getByTestId('room-call-tile')).toHaveCount(1);
});
