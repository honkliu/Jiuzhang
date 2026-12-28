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

/** Click a control; the controls fade out when idle, so move the mouse over the call first. */
async function press(page: Page, testId: string) {
  const { x, y, width, height } = (await page.getByTestId('room-call-video').boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.move(x + width / 2 + 5, y + height / 2);
  await page.getByTestId(testId).click();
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
  await expect(a.getByTestId('room-call-tile-self')).toHaveAttribute('data-video', 'on');

  // Upper case and separators (as when pasted) are cleaned up by the input boxes.
  await joinRoom(b, `${roomId.slice(0, 3).toUpperCase()}-${roomId.slice(3).toUpperCase()}`, 'A-B12');
  expect(await expectJoined(b)).toBe(roomId);
  await expect(b.getByTestId('room-call-window')).toHaveAttribute('data-creator', 'false');

  await expectRemoteMedia(a, 1);
  await expectRemoteMedia(b, 1);

  // The creator label travels through signalling.
  const bSeesA = b.getByTestId('room-call-tile').first();
  await expect(bSeesA).toContainText(/创建人|Creator/);
  await expect(a.getByTestId('room-call-tile').first()).not.toContainText(/创建人|Creator/);

  // Mute and camera-off propagate to the other side.
  await press(a, 'room-call-toggle-audio');
  await expect(bSeesA).toHaveAttribute('data-audio', 'off');
  await expect(bSeesA.getByTestId('tile-muted')).toBeVisible();
  await press(a, 'room-call-toggle-video');
  await expect(bSeesA).toHaveAttribute('data-video', 'off');
  await press(a, 'room-call-toggle-audio');
  await press(a, 'room-call-toggle-video');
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
  await press(b, 'room-call-leave');
  await expect(b.getByTestId('room-call-window')).toHaveCount(0);
  await expect(b.getByTestId('room-call-join')).toBeVisible();
  await expect(a.getByTestId('room-call-tile')).toHaveCount(0);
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
  await press(a, 'room-chat-toggle');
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
  await press(b, 'room-chat-toggle');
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
  await press(b, 'room-call-leave');
  await expect(b.getByTestId('room-call-window')).toHaveCount(0);
  await joinRoom(b, roomId);
  await expectJoined(b);
  await press(b, 'room-chat-toggle');
  await expect(b.getByTestId('room-chat-message')).toHaveCount(0);
});

test('layouts: gallery, speaker, and one person alone', async ({ browser }) => {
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
  await expect(stage).toHaveAttribute('data-layout', 'speaker');
  await press(a, 'room-call-grid');
  await expect(a.locator('[data-role="grid"]')).toHaveCount(3);

  // Double-clicking a tile in the grid makes it the large one.
  const secondId = await remote.nth(1).getAttribute('data-peer-id');
  await remote.nth(1).dblclick();
  await expect(stage).toHaveAttribute('data-layout', 'speaker');
  await expect(a.locator('[data-role="main"]')).toHaveAttribute('data-peer-id', secondId!);

  // Clicking a small picture swaps it in.
  await expect(a.locator('[data-role="thumb"]')).toHaveCount(2);
  await a.getByTestId('room-call-tile-self').click();
  await expect(a.getByTestId('room-call-tile-self')).toHaveAttribute('data-role', 'main');

  // Speaker again: one person alone; the others are hidden but still playing (so still heard).
  await press(a, 'room-call-layout');
  await expect(stage).toHaveAttribute('data-layout', 'solo');
  await expect(a.locator('[data-role="hidden"]')).toHaveCount(2);
  await expectRemoteMedia(a, 2);
  await expect
    .poll(() => remote.evaluateAll((els) => els.every((el) => !(el.querySelector('video') as HTMLVideoElement).paused)))
    .toBe(true);
  await press(a, 'room-call-layout');
  await expect(stage).toHaveAttribute('data-layout', 'speaker');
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
  await a.evaluate(() => localStorage.removeItem('roomCallVideoSize'));

  await joinRoom(a, '');
  const roomId = await expectJoined(a);
  await joinRoom(b, roomId);
  await joinRoom(c, roomId);
  await expectJoined(b);
  await expectJoined(c);
  await expectRemoteMedia(a, 2);

  const callWindow = a.getByTestId('room-call-window');
  const box = async () => (await callWindow.boundingBox())!;
  await press(a, 'room-call-expand');

  // Every layout, with and without chat, in a normal, a narrow-and-tall and a small viewport.
  for (const [width, height] of [[1400, 900], [480, 1000], [400, 560]]) {
    await a.setViewportSize({ width, height });
    for (const expanded of [false, true]) {
      if (expanded) await press(a, 'room-call-expand');
      for (const layout of ['grid', 'speaker', 'solo']) {
        await press(a, layout === 'grid' ? 'room-call-grid' : 'room-call-layout');
        await expect(a.getByTestId('room-call-tiles')).toHaveAttribute('data-layout', layout);
        for (const chat of [false, true]) {
          if (chat) await press(a, 'room-chat-toggle');
          await expect.poll(() => layoutProblems(a), { message: `${width}x${height} ${expanded ? 'expanded' : 'window'} ${layout} chat=${chat}` }).toEqual([]);
          if (chat) await press(a, 'room-chat-toggle');
        }
      }
      if (expanded) await press(a, 'room-call-expand');
    }
  }

  // Narrow and tall: equal tiles stack in one column instead of being cut into strips.
  await a.setViewportSize({ width: 480, height: 1000 });
  await press(a, 'room-call-grid');
  await press(a, 'room-call-expand');
  await expect(a.getByTestId('room-call-tiles')).toHaveAttribute('data-cols', '1');
  await press(a, 'room-call-expand');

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
  expect(smallest.height).toBe(240);
  await expect.poll(() => layoutProblems(a)).toEqual([]);

  await drag(-5000, -5000);
  const largest = await box();
  expect(largest.x).toBeGreaterThanOrEqual(15);
  expect(largest.y).toBeGreaterThanOrEqual(15);

  // The size is remembered for the next call.
  await drag(1400, 0);
  await drag(-150, 0);
  const kept = await box();
  await press(a, 'room-call-leave');
  await joinRoom(a, roomId);
  await expectJoined(a);
  await press(a, 'room-call-expand');
  const again = await box();
  expect(Math.round(again.width)).toBe(Math.round(kept.width));
  expect(Math.round(again.height)).toBe(Math.round(kept.height));

  // The left and top edges resize one way each.
  await a.mouse.move(again.x + again.width / 2, again.y + again.height / 2);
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

  // A second guest opens the link and is in the call right away, under the name in it.
  const g2 = await guest();
  await g2.page.goto(`${g1.page.url()}&name=Bob`);
  expect(await expectJoined(g2.page)).toBe(roomId);
  await expect.poll(() => new URL(g2.page.url()).search).toBe(`?room=${roomId}&token=q7`);

  // Without a name in the link: Guest.
  const g3 = await guest();
  await g3.page.goto(g1.page.url());
  await expectJoined(g3.page);
  await expect(g1.page.locator('[data-testid="room-call-tile"][data-name="Guest"]')).toHaveCount(1);
  await press(g3.page, 'room-call-leave');
  await expect(g1.page.getByTestId('room-call-tile')).toHaveCount(1);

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

  // Leaving brings back the form, and a reload does not join again.
  await press(g2.page, 'room-call-leave');
  await expect(g2.page.getByTestId('room-call-window')).toHaveCount(0);
  await expect(g2.page.getByTestId('square-join')).toBeEnabled();
  expect(new URL(g2.page.url()).search).toBe('');
  await expect(g1.page.getByTestId('room-call-tile')).toHaveCount(1);
});

test('the video fills the screen and a tap shows or hides the controls without moving it', async ({ browser }) => {
  const open = async (options: Parameters<Browser['newContext']>[0], url: string) => {
    const context = await browser.newContext(options);
    contexts.push(context);
    const page = await context.newPage();
    await page.goto(url);
    if (!url.includes('?')) await page.getByTestId('square-join').click();
    await expectJoined(page);
    return page;
  };
  const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, '/square');
  const callWindow = phone.getByTestId('room-call-window');
  const main = phone.locator('[data-role="main"]');

  // Alone: the controls fade out too.
  await expect(callWindow).toHaveAttribute('data-controls', 'hidden');
  await phone.touchscreen.tap(150, 420);

  await open({}, phone.url());
  await expectRemoteMedia(phone, 1);
  await phone.getByTestId('room-call-toggle-audio').tap();
  const shown = await main.boundingBox();
  expect(shown).toEqual({ x: 0, y: 0, width: 390, height: 844 });

  await expect(callWindow).toHaveAttribute('data-controls', 'hidden');
  await expect(phone.getByTestId('room-call-leave')).toBeHidden();
  await expect(phone.getByTestId('room-call-self-muted')).toBeVisible();
  expect(await main.boundingBox()).toEqual(shown);

  await phone.touchscreen.tap(150, 420);
  await expect(phone.getByTestId('room-call-leave')).toBeVisible();
  await phone.touchscreen.tap(150, 420);
  await expect(phone.getByTestId('room-call-leave')).toBeHidden();

  // The whole camera picture is shown.
  expect(await main.locator('video').evaluate((video) => getComputedStyle(video).objectFit)).toBe('contain');

  // The chat is its own panel below the video, and the controls still float and fade out.
  await phone.touchscreen.tap(150, 420);
  await phone.getByTestId('room-chat-toggle').tap();
  const video = (await phone.getByTestId('room-call-video').boundingBox())!;
  expect((await phone.getByTestId('room-chat').boundingBox())!.y).toBeGreaterThanOrEqual(video.y + video.height);
  await expect(callWindow).toHaveAttribute('data-controls', 'hidden');
});

test('a shared screen is one more participant, shown large to the others', async ({ browser }) => {
  const join = async (name: string, room = 'scrn1') => {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    // Keep the connections, to check what is really sent.
    await page.addInitScript(() => {
      const w = window as any;
      w.pcs = [];
      const Native = window.RTCPeerConnection;
      w.RTCPeerConnection = class extends Native {
        constructor(config?: RTCConfiguration) {
          super(config);
          w.pcs.push(this);
        }
      };
      const capture = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getDisplayMedia = async (options) => (w.captured = await capture(options));
    });
    await page.goto(`/square?room=${room}&name=${name}`);
    await expectJoined(page);
    return page;
  };
  const directions = (page: Page) =>
    page.evaluate(() =>
      ((window as any).pcs as RTCPeerConnection[])
        .filter((pc) => pc.connectionState === 'connected')
        .map((pc) => pc.getTransceivers().map((t) => t.currentDirection).join())
        .sort(),
    );
  const screenOn = (page: Page, name = 'Alice') => page.locator(`[data-screen="true"][data-name^="${name}"]`);

  const alice = await join('Alice');
  const bob = await join('Bob');
  await expectRemoteMedia(bob, 1);
  await press(bob, 'room-call-grid');

  await press(alice, 'room-call-share-screen');
  await expect(alice.getByTestId('room-call-sharing')).toBeVisible();
  await expect(screenOn(bob)).toHaveAttribute('data-role', 'main');
  await expectRemoteMedia(bob, 2);
  // Alice does not get her own screen, and Bob does not send his camera a second time.
  await expect(alice.getByTestId('room-call-tile')).toHaveCount(1);
  expect(await directions(bob)).toEqual(['recvonly,recvonly', 'sendrecv,sendrecv']);

  // Others can still be picked, and someone who joins later gets the screen too.
  await bob.locator('[data-testid="room-call-tile"][data-name="Alice"]').click();
  await expect(screenOn(bob)).toHaveAttribute('data-role', 'thumb');
  const carol = await join('Carol');
  await expect(screenOn(carol)).toHaveAttribute('data-role', 'main');
  await expectRemoteMedia(carol, 3);
  expect(await directions(carol)).toEqual(['recvonly,recvonly', 'sendrecv,sendrecv', 'sendrecv,sendrecv']);

  // Two people can share at the same time.
  await press(bob, 'room-call-share-screen');
  await expect(screenOn(alice, 'Bob')).toHaveAttribute('data-role', 'main');
  await expectRemoteMedia(carol, 4);
  await expect(bob.getByTestId('room-call-tile')).toHaveCount(3);
  await bob.getByTestId('room-call-stop-sharing').click();
  await expect(screenOn(alice, 'Bob')).toHaveCount(0);

  // Chat reaches each person once.
  await press(carol, 'room-chat-toggle');
  await carol.getByTestId('room-chat-input').fill('hi');
  await carol.getByTestId('room-chat-send').click();
  await press(bob, 'room-chat-toggle');
  await expect(bob.getByTestId('room-chat-message')).toHaveCount(1);

  // Stopping ends the screen only; leaving takes the screen along.
  await alice.getByTestId('room-call-stop-sharing').click();
  await expect(screenOn(bob)).toHaveCount(0);
  await expect(bob.getByTestId('room-call-tile')).toHaveCount(2);
  await press(alice, 'room-call-share-screen');
  await expect(screenOn(bob)).toHaveAttribute('data-role', 'main');
  await alice.close();
  await expect(bob.getByTestId('room-call-tile')).toHaveCount(1);

  // The Leave button also ends the capture itself, so nothing is left to send.
  await press(bob, 'room-call-share-screen');
  await expect(screenOn(carol, 'Bob')).toHaveAttribute('data-role', 'main');
  await press(bob, 'room-call-leave');
  await expect(carol.getByTestId('room-call-tile')).toHaveCount(0);
  expect(await bob.evaluate(() => ((window as any).captured as MediaStream).getTracks().map((t) => t.readyState))).not.toContain('live');
});
