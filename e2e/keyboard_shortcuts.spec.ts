import { test, expect, Page } from '@playwright/test';
import { setVideoCurrentTime, waitForVideoToPlay } from './functions/video';

// Volume, mute and the arrow/Home/End keys on the content are covered in volume_mute.spec.ts and playback_seek.spec.ts.
// VAST 4.0 spec reference for the ad tests: IAB VAST 4.0, "Tracking" section (~p.19).
const TRACKING_BASE = 'http://www.example.com/tracking/';
const AD_VAST = '/static/e2e/vast_linear_user_tracking.xml';
const AD_DURATION = 15;
const CONTENT_DURATION = 60;
// The position class (fluid_mini_player_mode--bottom-right) stays after closing the miniplayer
const MINI_PLAYER_CLASS = /fluid_mini_player_mode(\s|$)/;

const wrapper = (page: Page) => page.locator('#fluid_video_wrapper_fluid-player-e2e-case');
const video = (page: Page) => page.locator('video');
const isFullscreen = (page: Page) => page.evaluate(() => !!document.fullscreenElement);
const scrollTop = (page: Page) => page.evaluate(() => window.scrollY);

const open = (page: Page, params: Record<string, string> = {}) =>
    page.goto(`/keyboard_shortcuts.html?${new URLSearchParams(params)}`);

/** Click the player: this starts the video, and makes the player listen to the keyboard */
async function start(page: Page, duration: number = CONTENT_DURATION): Promise<void> {
    await wrapper(page).click();
    await expect(video(page)).toHaveJSProperty('duration', duration);
    await waitForVideoToPlay(video(page));
}

async function expectPaused(page: Page, paused: boolean): Promise<void> {
    await expect(video(page)).toHaveJSProperty('paused', paused);
}

test.describe('keyboard shortcuts', () => {
    test.beforeEach(() => {
        console.log(`Running ${test.info().title}`);
    });

    for (const key of ['Space', 'Enter']) {
        test(`${key} should pause and resume the video, without scrolling the page`, async ({ page }) => {
            await open(page);
            await start(page);

            await page.keyboard.press(key);
            await expectPaused(page, true);
            await expect(page.locator('.fluid_button_play')).toBeVisible();

            await page.keyboard.press(key);
            await expectPaused(page, false);
            await expect(page.locator('.fluid_button_pause')).toBeVisible();

            expect(await scrollTop(page)).toBe(0);
        });
    }

    test('f should enter and leave fullscreen, and keep the video playing', async ({ page }) => {
        await open(page);
        await start(page);

        await page.keyboard.press('f');
        await expect.poll(() => isFullscreen(page)).toBe(true);

        await page.keyboard.press('f');
        await expect.poll(() => isFullscreen(page)).toBe(false);
        await expectPaused(page, false);
    });

    test('i should open and close the miniplayer, and keep the video playing', async ({ page }) => {
        await open(page);
        await start(page);

        await page.keyboard.press('i');
        await expect(wrapper(page)).toHaveClass(MINI_PLAYER_CLASS);

        await page.keyboard.press('i');
        await expect(wrapper(page)).not.toHaveClass(MINI_PLAYER_CLASS);
        await expectPaused(page, false);
    });

    test('i should do nothing when the miniplayer is disabled', async ({ page }) => {
        await open(page, { layout: JSON.stringify({ miniPlayer: { enabled: false } }) });
        await start(page);

        await page.keyboard.press('i');
        // Handled after "i", so the miniplayer would be open by now
        await page.keyboard.press('Space');
        await expectPaused(page, true);
        await expect(wrapper(page)).not.toHaveClass(MINI_PLAYER_CLASS);
    });

    test('0 to 9 should go to that tenth of the video and keep it paused', async ({ page }) => {
        await open(page);
        await start(page);
        await page.keyboard.press('Space');
        await expectPaused(page, true);

        // 0 comes last, so it has to move the video too
        for (const digit of [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]) {
            await page.keyboard.press(String(digit));
            await expect(video(page)).toHaveJSProperty('currentTime', CONTENT_DURATION * digit / 10);
        }
        await expectPaused(page, true);
    });

    test('should leave the keyboard to the page until the player is clicked', async ({ page }) => {
        await open(page);

        // Without a click, because a click outside the player also stops the shortcuts
        await page.locator('#search').focus();
        await page.keyboard.type('fim 5');
        await expect(page.locator('#search')).toHaveValue('fim 5');

        await expectPaused(page, true);
        await expect(video(page)).toHaveJSProperty('currentTime', 0);
        await expect(video(page)).toHaveJSProperty('muted', false);
        expect(await isFullscreen(page)).toBe(false);
        await expect(wrapper(page)).not.toHaveClass(MINI_PLAYER_CLASS);
    });

    test('should give the keyboard back to the page when the viewer clicks outside the player', async ({ page }) => {
        await open(page);
        await start(page);

        await page.locator('#search').click();
        await page.keyboard.type('fim 5');
        await expect(page.locator('#search')).toHaveValue('fim 5');

        await expectPaused(page, false);
        await expect(video(page)).toHaveJSProperty('muted', false);
        expect(await isFullscreen(page)).toBe(false);
        await expect(wrapper(page)).not.toHaveClass(MINI_PLAYER_CLASS);
        expect(await video(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(CONTENT_DURATION / 2);

        // Space scrolls the page again
        await page.locator('#below-player').click();
        await page.keyboard.press('Space');
        await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
        await expectPaused(page, false);
    });

    test('should listen to the keyboard again when the viewer clicks the player again', async ({ page }) => {
        await open(page);
        await start(page);
        await page.locator('#search').click();

        // A second click on the video itself could count as a double click, which opens fullscreen
        const playPauseButton = page.locator('.fluid_control_playpause');
        await playPauseButton.click();
        await expectPaused(page, true);
        await playPauseButton.click();
        await expectPaused(page, false);

        // After several clicks, a key press must still be handled only once
        await page.keyboard.press('m');
        await expect(video(page)).toHaveJSProperty('muted', true);
        await page.keyboard.press('Space');
        await expectPaused(page, true);
    });

    test('should ignore every shortcut when keyboardControl is off', async ({ page }) => {
        await open(page, { layout: JSON.stringify({ keyboardControl: false }) });
        await start(page);
        await setVideoCurrentTime(video(page), 20);

        for (const key of ['f', 'i', 'm', 'ArrowDown', 'ArrowRight', '9', 'Home', 'Enter']) {
            await page.keyboard.press(key);
        }
        // The page keeps the normal use of the keys
        await page.keyboard.press('Space');
        await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);

        await expectPaused(page, false);
        await expect(video(page)).toHaveJSProperty('muted', false);
        await expect(video(page)).toHaveJSProperty('volume', 1);
        expect(await isFullscreen(page)).toBe(false);
        await expect(wrapper(page)).not.toHaveClass(MINI_PLAYER_CLASS);
        const time = await video(page).evaluate((v: HTMLVideoElement) => v.currentTime);
        expect(time).toBeGreaterThanOrEqual(20);
        expect(time).toBeLessThan(28);
    });

    test.describe('during a linear ad', () => {
        let seenEvents: string[];

        // Only the events a key press can cause, in the order they were requested
        const userEvents = () => seenEvents.filter((event) => !['impression', 'start'].includes(event));

        test.beforeEach(async ({ page }) => {
            seenEvents = [];
            await page.route(`${TRACKING_BASE}*`, (route) => {
                seenEvents.push(route.request().url().replace(TRACKING_BASE, ''));
                return route.fulfill({ status: 200, body: '' });
            });

            await open(page, { vastTag: AD_VAST });
            await start(page, AD_DURATION);
            await expect.poll(() => seenEvents).toContain('start');
        });

        test('Space should pause and resume the ad, and track both once', async ({ page }) => {
            await page.keyboard.press('Space');
            await expectPaused(page, true);
            await expect.poll(userEvents).toEqual(['pause']);

            await page.keyboard.press('Space');
            await expectPaused(page, false);
            await expect.poll(userEvents).toEqual(['pause', 'resume']);
            await expect(video(page)).toHaveJSProperty('duration', AD_DURATION);
        });

        test('m should mute and unmute the ad, and track both once', async ({ page }) => {
            await page.keyboard.press('m');
            await expect(video(page)).toHaveJSProperty('muted', true);
            await expect.poll(userEvents).toEqual(['mute']);

            await page.keyboard.press('m');
            await expect(video(page)).toHaveJSProperty('muted', false);
            await expect.poll(userEvents).toEqual(['mute', 'unmute']);
        });

        test('f should enter and leave fullscreen, and track the size changes', async ({ page }) => {
            await page.keyboard.press('f');
            await expect.poll(() => isFullscreen(page)).toBe(true);
            await expect.poll(() => userEvents().sort()).toEqual(['fullscreen', 'playerExpand']);

            await page.keyboard.press('f');
            await expect.poll(() => isFullscreen(page)).toBe(false);
            await expect.poll(() => userEvents().sort()).toEqual(['fullscreen', 'playerCollapse', 'playerExpand']);
            await expectPaused(page, false);
        });

        test('i should move the ad to the miniplayer and back, and track the size changes', async ({ page }) => {
            await page.keyboard.press('i');
            await expect(wrapper(page)).toHaveClass(MINI_PLAYER_CLASS);
            await expect.poll(userEvents).toEqual(['playerCollapse']);

            await page.keyboard.press('i');
            await expect(wrapper(page)).not.toHaveClass(MINI_PLAYER_CLASS);
            await expect.poll(userEvents).toEqual(['playerCollapse', 'playerExpand']);
            await expectPaused(page, false);
        });
    });
});
