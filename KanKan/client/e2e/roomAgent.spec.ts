import path from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * KanKan's AI room agent: it joins a room call when a member invites it, listens to everyone and
 * posts live translations (Hy-SimulMT) to the call chat. Needs the API's RoomAgent:SimulMT settings.
 */

// The guest's microphone plays recorded English speech (looped) instead of Chromium's beep.
test.use({
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      `--use-file-for-fake-audio-capture=${path.join(__dirname, 'fixtures', 'speech-en.wav')}`,
    ],
  },
});

test('a guest on /square invites the agent and sees their speech translated in the chat', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/square');
  await page.getByTestId('square-name').fill('Alice');
  await page.getByTestId('square-join').click();
  await expect(page.getByTestId('room-call-window')).toHaveAttribute('data-status', 'joined');

  await page.getByTestId('room-call-invite-agent').click();
  const agentTile = page.locator('[data-testid="room-call-tile"][data-agent="true"]');
  await expect(agentTile).toHaveAttribute('data-connection-state', 'connected');
  await expect(page.getByTestId('room-call-invite-agent')).toBeDisabled();
  // The chat opens, and the agent greets everyone with its commands.
  await expect(page.getByTestId('room-chat')).toBeVisible();
  await expect(page.getByTestId('room-chat-message').filter({ hasText: '/lang' }).first()).toBeVisible();

  await page.getByTestId('room-chat-input').fill('/lang en');
  await page.getByTestId('room-chat-input').press('Enter');
  await expect(page.getByTestId('room-chat-message').filter({ hasText: 'Alice 说英文' })).toBeVisible();

  // The translation streams: a live line appears while Alice speaks and is rewritten in place,
  // then settles into the final sentence.
  await expect(page.locator('[data-testid="room-chat-message"][data-partial="true"]').filter({ hasText: 'Alice：' }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.locator('[data-testid="room-chat-message"]:not([data-partial])').filter({ hasText: /Alice：.*[\u4e00-\u9fff]/ }).first(),
  ).toBeVisible({ timeout: 60_000 });

  // /bye sends the agent away; it can be invited again.
  await page.getByTestId('room-chat-input').fill('/bye');
  await page.getByTestId('room-chat-input').press('Enter');
  await expect(agentTile).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('room-call-invite-agent')).toBeEnabled();

  await page.getByTestId('room-call-leave').click();
  await expect(page.getByTestId('room-call-window')).toHaveCount(0);
});
