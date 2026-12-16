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

  // Upper-case input is normalised by the input boxes.
  await joinRoom(b, roomId.toUpperCase(), 'AB12');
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
