import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

// VAST 4.0 spec reference: IAB VAST 4.0, "Tracking" section (~p.19) and the NonLinearAds element.
// An onPauseRoll is a NonLinear ad that is only displayed while the content is paused.
const TRACKING_BASE = 'http://www.example.com/nonlinear/';
const LANDING_URL = 'http://www.example.com/nonlinear-landing';

// The player shows the ad 500ms after pausing. Wait longer than that before checking that it is not shown
const PAUSE_AD_DELAY_MARGIN = 1500;

test.describe('VAST pause ad (onPauseRoll)', () => {
    let seenEvents: string[];

    const overlay = (page: Page) => page.locator('.fluid_nonLinear_ad');
    const togglePlayback = (page: Page) => page.locator('.fluid_control_playpause').first().click();
    const isPaused = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused);
    const countOf = (name: string) => seenEvents.filter((event) => event === name).length;

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        seenEvents = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) => {
            const url = route.request().url();
            if (url.startsWith(TRACKING_BASE)) {
                seenEvents.push(url.replace(TRACKING_BASE, ''));
            }
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });
    });

    /** Start the content and wait until the player has loaded the pause ad's VAST */
    const startContent = async (page: Page) => {
        await page.goto('/ads_pause_roll.html');
        const vastResponse = page.waitForResponse('**/vast_nonlinear_e2e.xml');
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
        await vastResponse;
        await waitForVideoToPlay(page.locator('video'));
        await expect.poll(() => getVideoCurrentTime(page.locator('video'))).toBeGreaterThan(1);
    };

    test('should only show the ad once the content is paused, and track impression and start', async ({ page }) => {
        await startContent(page);
        await expect(overlay(page)).toHaveCount(0);
        expect(seenEvents).toEqual([]);

        await togglePlayback(page);
        await expect(overlay(page)).toBeVisible();
        await expect(overlay(page).locator('img')).toHaveAttribute('src', /\/static\/media\/banner_480x90\.png$/);
        await expect.poll(() => countOf('impression')).toBe(1);
        await expect.poll(() => countOf('start')).toBe(1);

        expect(await isPaused(page)).toBe(true);
        expect(seenEvents).not.toContain('complete');
    });

    test('should hide the ad on resume and show it again on the next pause without repeating the tracking', async ({ page }) => {
        const video = page.locator('video');
        await startContent(page);

        await togglePlayback(page);
        await expect(overlay(page)).toBeVisible();
        await expect.poll(() => countOf('start')).toBe(1);
        const pausedAt = await getVideoCurrentTime(video);

        await togglePlayback(page);
        await expect(overlay(page)).toBeHidden();
        await expect.poll(() => countOf('complete')).toBe(1);
        await expect.poll(() => getVideoCurrentTime(video)).toBeGreaterThan(pausedAt + 0.5);
        await expect(overlay(page)).toBeHidden();

        await togglePlayback(page);
        await expect(overlay(page)).toBeVisible();
        await togglePlayback(page);
        await expect(overlay(page)).toBeHidden();

        // Leave time for repeated calls to come in
        await page.waitForTimeout(500);
        expect([...seenEvents].sort()).toEqual(['complete', 'impression', 'start']);
    });

    test('should remove the ad with the close button, keep the content paused and not show the ad again', async ({ page }) => {
        await startContent(page);
        await togglePlayback(page);
        await expect(overlay(page)).toBeVisible();

        await overlay(page).hover();
        await overlay(page).locator('.close_button').click();
        await expect(overlay(page)).toHaveCount(0);
        await expect.poll(() => countOf('close')).toBe(1);
        expect(await isPaused(page)).toBe(true);

        await togglePlayback(page);
        await waitForVideoToPlay(page.locator('video'));
        await togglePlayback(page);
        await expect.poll(() => isPaused(page)).toBe(true);
        await page.waitForTimeout(PAUSE_AD_DELAY_MARGIN);
        await expect(overlay(page)).toHaveCount(0);

        // Closed by the viewer, so it did not complete
        expect(seenEvents).not.toContain('complete');
    });

    test('should open the click-through URL and keep the content paused when the ad is clicked', async ({ page }) => {
        await startContent(page);
        await togglePlayback(page);
        await expect(overlay(page)).toBeVisible();

        const [popup] = await Promise.all([
            page.waitForEvent('popup'),
            overlay(page).locator('img').click(),
        ]);
        await expect(popup).toHaveURL(LANDING_URL);
        await popup.close();

        expect(await isPaused(page)).toBe(true);
        await expect(overlay(page)).toBeVisible();
    });

    test('should show the ad when pausing with the keyboard or the API', async ({ page }) => {
        await startContent(page);

        await page.keyboard.press('Space');
        await expect(overlay(page)).toBeVisible();
        await page.keyboard.press('Space');
        await expect(overlay(page)).toBeHidden();
        await waitForVideoToPlay(page.locator('video'));

        await page.evaluate(() => (window as any).instance.pause());
        await expect(overlay(page)).toBeVisible();
        await page.evaluate(() => (window as any).instance.play());
        await expect(overlay(page)).toBeHidden();
    });

    test('should not show the ad when a linear preRoll is paused, only when the content is', async ({ page }) => {
        const video = page.locator('video');
        const currentSrc = () => video.evaluate((v: HTMLVideoElement) => v.currentSrc);

        await page.goto('/ads_pause_roll.html?preRoll=1');
        const vastResponse = page.waitForResponse('**/vast_nonlinear_e2e.xml');
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
        await vastResponse;
        await expect.poll(currentSrc).toContain('ad_5s.mp4');
        await waitForVideoToPlay(video);
        await expect.poll(() => getVideoCurrentTime(video)).toBeGreaterThan(0.5);

        await togglePlayback(page);
        await expect.poll(() => isPaused(page)).toBe(true);
        await page.waitForTimeout(PAUSE_AD_DELAY_MARGIN);
        expect(await currentSrc()).toContain('ad_5s.mp4');
        await expect(overlay(page)).toHaveCount(0);
        expect(seenEvents).toEqual([]);

        // Let the preRoll finish, then pause the content
        await togglePlayback(page);
        await expect.poll(currentSrc, { timeout: 15000 }).toContain('content_60s.mp4');
        await waitForVideoToPlay(video);
        await expect.poll(() => getVideoCurrentTime(video)).toBeGreaterThan(0.5);
        await togglePlayback(page);
        await expect(overlay(page)).toBeVisible();
        await expect.poll(() => countOf('start')).toBe(1);
    });
});
