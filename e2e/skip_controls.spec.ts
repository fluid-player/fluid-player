import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { getVideoCurrentTime, setVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * layoutControls.controlForwardBackward: skipping 10 seconds with the buttons in the control bar (show),
 * or by double tapping the video on a touch screen (doubleTapMobile)
 */
test.describe('skip forward and backward', () => {

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        // Keep ad tracking and landing pages off the network
        await page.context().route('http://www.example.com/**', (route) => route.fulfill({ status: 200, body: '' }));
    });

    test.describe('buttons', () => {

        test('should not show the buttons by default', async ({ page }) => {
            await openPlayer(page);

            await expect(playPauseButton(page)).toBeVisible();
            await expect(forwardButton(page)).toHaveCount(0);
            await expect(backButton(page)).toHaveCount(0);
        });

        test('should skip 10 seconds forward and backward in a paused video, and keep it paused', async ({ page }) => {
            await openPlayer(page, { skip: { show: true } });
            await pauseAt(page, 30);

            await forwardButton(page).click();
            await expectTime(page, 40);
            await forwardButton(page).click();
            await expectTime(page, 50);
            await backButton(page).click();
            await expectTime(page, 40);
            expect(await isPaused(page)).toBe(true);
        });

        test('should keep playing after a skip', async ({ page }) => {
            await openPlayer(page, { skip: { show: true } });
            await play(page);

            await forwardButton(page).click();
            const time = await getVideoCurrentTime(video(page));
            expect(time).toBeGreaterThan(10);
            expect(time).toBeLessThan(20);
            await expectToPlayOn(page);
        });

        test('should stop at the start and at the end of the video', async ({ page }) => {
            await openPlayer(page, { skip: { show: true } });
            await pauseAt(page, 4);

            await backButton(page).click();
            await expectTime(page, 0);

            await setVideoCurrentTime(video(page), 55);
            await forwardButton(page).click();
            await expectTime(page, 60);
        });

        test('should show the icon of the direction for a moment', async ({ page }) => {
            await openPlayer(page, { skip: { show: true } });
            await pauseAt(page, 30);
            await recordIcons(page);

            await forwardButton(page).click();
            await expect.poll(() => shownIcons(page)).toEqual(['forward']);
            await expect(forwardIcon(page)).toHaveCSS('opacity', '0');

            await backButton(page).click();
            await expect.poll(() => shownIcons(page)).toEqual(['forward', 'backward']);
            await expect(backwardIcon(page)).toHaveCSS('opacity', '0');
        });
    });

    test.describe('buttons with ads', () => {

        test('should not skip in a linear preRoll, only in the content after it', async ({ page }) => {
            await openPlayer(page, { skip: { show: true }, ads: [{ roll: 'preRoll' }] });
            await playPauseButton(page).click();
            await waitForAd(page);
            const seeks = await recordSeeks(page);

            await forwardButton(page).click();
            await backButton(page).click();
            await expectToPlayOn(page);
            expect(await seeks()).toBe(0);
            expect(await currentFile(page)).toBe('ad_5s.mp4');

            await skipAd(page);
            await waitForContent(page);
            await forwardButton(page).click();
            await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(10);
        });

        test('should not move the content when a button is clicked during a midRoll', async ({ page }) => {
            await openPlayer(page, { skip: { show: true }, ads: [{ roll: 'midRoll', timer: 2 }] });
            await playPauseButton(page).click();
            await waitForAd(page);

            await forwardButton(page).click();
            await forwardButton(page).click();

            await skipAd(page);
            await waitForContent(page);
            expect(await getVideoCurrentTime(video(page))).toBeLessThan(6);
        });

        test('should play the preRoll first when the viewer skips before the first play', async ({ page }) => {
            await openPlayer(page, { skip: { show: true }, ads: [{ roll: 'preRoll' }] });
            await forwardButton(page).click();
            await expectTime(page, 10);

            await playPauseButton(page).click();
            await waitForAd(page);
            await skipAd(page);
            await waitForContent(page);
            // The player goes back 1 second after an ad
            await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThanOrEqual(9);
            expect(await getVideoCurrentTime(video(page))).toBeLessThan(15);
        });

        test('should skip in the content under an overlay ad, and keep the overlay', async ({ page }) => {
            await openPlayer(page, {
                skip: { show: true },
                ads: [{ roll: 'preRoll', vastTag: '/static/vast_nonlinear_e2e.xml', nonLinearDuration: 30 }],
            });
            await playPauseButton(page).click();
            await expect(page.locator('.fluid_nonLinear_ad')).toBeVisible();

            await forwardButton(page).click();
            await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(10);
            await expectToPlayOn(page);
            await expect(page.locator('.fluid_nonLinear_ad')).toBeVisible();
        });
    });

    test('should not skip when double clicking with a mouse', async ({ page }) => {
        await openPlayer(page);
        await pauseAt(page, 30);
        const seeks = await recordSeeks(page);

        await video(page).dblclick({ position: FORWARD_SIDE });
        // The double click did reach the player
        await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
        expect(await seeks()).toBe(0);
    });

    test.describe('double tap on a touch screen', () => {
        test.use({ hasTouch: true });

        test('should skip in the direction of the side that is tapped, and keep playing', async ({ page }) => {
            await openPlayer(page);
            await play(page);
            await setVideoCurrentTime(video(page), 30);
            await recordIcons(page);

            await tap(page, FORWARD_SIDE, 2);
            await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThanOrEqual(40);
            await expect.poll(() => shownIcons(page)).toEqual(['forward']);

            // The two taps must not pause the video either
            await waitForNextTap(page);
            await expectToPlayOn(page);
            await tap(page, BACKWARD_SIDE, 2);
            await expect.poll(() => getVideoCurrentTime(video(page))).toBeLessThan(40);
            expect(await getVideoCurrentTime(video(page))).toBeGreaterThanOrEqual(30);
            await expect.poll(() => shownIcons(page)).toEqual(['forward', 'backward']);

            await expectToPlayOn(page);
        });

        test('should pause and resume with a single tap, without skipping', async ({ page }) => {
            await openPlayer(page);
            await play(page);
            const seeks = await recordSeeks(page);

            await tap(page, FORWARD_SIDE);
            await expect.poll(() => isPaused(page)).toBe(true);
            await tap(page, FORWARD_SIDE);
            await expect.poll(() => isPaused(page)).toBe(false);
            expect(await seeks()).toBe(0);
        });

        test('doubleTapMobile: false should not skip', async ({ page }) => {
            await openPlayer(page, { skip: { doubleTapMobile: false } });
            await play(page);
            const seeks = await recordSeeks(page);

            await tap(page, FORWARD_SIDE, 2);
            await waitForNextTap(page);
            expect(await seeks()).toBe(0);
        });

        test('should not skip in a linear ad', async ({ page }) => {
            await openPlayer(page, { ads: [{ roll: 'preRoll' }] });
            await playPauseButton(page).tap();
            await waitForAd(page);
            const seeks = await recordSeeks(page);

            await tap(page, FORWARD_SIDE, 2);
            await waitForNextTap(page);
            expect(await seeks()).toBe(0);
            expect(await currentFile(page)).toBe('ad_5s.mp4');
        });

        test('should skip with the buttons too', async ({ page }) => {
            await openPlayer(page, { skip: { show: true } });
            await play(page);

            await forwardButton(page).tap();
            await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(10);
            await expectToPlayOn(page);
        });
    });
});

type Options = { skip?: object, ads?: object[] };

// Positions in the video of 800 x 450 px, away from the controls
const BACKWARD_SIDE = { x: 200, y: 100 };
const FORWARD_SIDE = { x: 600, y: 100 };

const video = (page: Page) => page.locator('video');
const playPauseButton = (page: Page) => page.locator('.fluid_control_playpause');
const backButton = (page: Page) => page.locator('.fluid_button_skip_back');
const forwardButton = (page: Page) => page.locator('.fluid_button_skip_forward');
const backwardIcon = (page: Page) => page.locator('.fluid_player_skip_offset__backward-icon');
const forwardIcon = (page: Page) => page.locator('.fluid_player_skip_offset__forward-icon');
const isPaused = (page: Page) => page.evaluate(() => document.querySelector('video')!.paused);
const currentFile = (page: Page) => page.evaluate(() => document.querySelector('video')!.currentSrc.split('/').pop());

async function openPlayer(page: Page, options: Options = {}) {
    const params = new URLSearchParams(Object.entries(options).map(([name, value]) => [name, JSON.stringify(value)]));
    await page.goto(`/skip_controls.html?${params}`);
    await page.waitForFunction(() => document.querySelector('video')!.readyState >= 1);
}

/** Start the content and let it get past the start */
async function play(page: Page) {
    await playPauseButton(page).click();
    await waitForVideoToPlay(video(page));
    await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(0.3);
}

/** Start the content, then pause it at an exact time */
async function pauseAt(page: Page, time: number) {
    await play(page);
    await playPauseButton(page).click();
    await expect.poll(() => isPaused(page)).toBe(true);
    await setVideoCurrentTime(video(page), time);
    await expectTime(page, time);
    // The time changes before the seek is done, and recordSeeks would count its late 'seeking' event
    await expect.poll(() => page.evaluate(() => document.querySelector('video')!.seeking)).toBe(false);
}

async function expectTime(page: Page, time: number) {
    await expect.poll(() => getVideoCurrentTime(video(page))).toBeCloseTo(time, 1);
}

async function expectToPlayOn(page: Page) {
    const time = await getVideoCurrentTime(video(page));
    await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(time + 0.5);
    expect(await isPaused(page)).toBe(false);
}

async function waitForAd(page: Page) {
    await expect.poll(() => currentFile(page), { timeout: 10000 }).toBe('ad_5s.mp4');
    await waitForVideoToPlay(video(page));
}

async function waitForContent(page: Page) {
    await expect.poll(() => currentFile(page), { timeout: 15000 }).toBe('content_60s.mp4');
    await waitForVideoToPlay(video(page));
}

async function tap(page: Page, position: { x: number, y: number }, times = 1) {
    const box = (await video(page).boundingBox())!;
    for (let i = 0; i < times; i++) {
        await page.touchscreen.tap(box.x + position.x, box.y + position.y);
    }
}

/** The player waits 300 ms for a second tap before it handles a single one */
async function waitForNextTap(page: Page) {
    await page.waitForTimeout(500);
}

/** Count the seeks from now on */
async function recordSeeks(page: Page): Promise<() => Promise<number>> {
    await page.evaluate(() => {
        (window as any).seeks = 0;
        document.querySelector('video')!.addEventListener('seeking', () => (window as any).seeks++);
    });

    return () => page.evaluate(() => (window as any).seeks);
}

/** Remember which skip icons fade in from now on, as they are only on screen for a moment */
async function recordIcons(page: Page) {
    await page.evaluate(() => {
        (window as any).shownIcons = [];
        for (const direction of ['forward', 'backward']) {
            const icon = document.querySelector(`.fluid_player_skip_offset__${direction}-icon`)!;
            icon.addEventListener('transitionend', () => {
                if (getComputedStyle(icon).opacity === '1') {
                    (window as any).shownIcons.push(direction);
                }
            });
        }
    });
}

const shownIcons = (page: Page) => page.evaluate(() => (window as any).shownIcons);
