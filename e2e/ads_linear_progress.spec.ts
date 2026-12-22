import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { getVideoCurrentTime, waitForVideoDurationChange, waitForVideoToPlay } from './functions/video';

// VAST 4.0 spec reference: IAB VAST 4.0, "Tracking" section (~p.19).
// A progress event is requested when the linear ad has played up to its offset attribute.
// The ad is 5 seconds long and has progress events at 1s, 3s (two URLs), 4s and 10s.
const TRACKING_BASE = 'http://www.example.com/tracking/';

test.describe('VAST linear ad progress tracking', () => {
    let seenEvents: string[];

    const progressCalls = () => seenEvents.filter((name) => name.startsWith('progress-'));

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        seenEvents = [];

        await page.route(`${TRACKING_BASE}*`, (route) => {
            seenEvents.push(route.request().url().replace(TRACKING_BASE, ''));
            return route.fulfill({ status: 200, body: '' });
        });

        await page.goto('/ads_linear_progress.html');
    });

    const startAd = async (page: Page) => {
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
        await expect.poll(() => seenEvents).toContain('impression');
        await waitForVideoToPlay(page.locator('video'));
    };

    test('should request every progress URL once, in offset order, and none past the end of the ad', async ({ page }) => {
        await startAd(page);
        const adDuration = await page.locator('video').evaluate((v: HTMLVideoElement) => v.duration);

        // Wait for the content to play past the ad, so late or repeated calls are caught too
        await waitForVideoDurationChange(page, adDuration, 15000);
        await expect.poll(() => getVideoCurrentTime(page.locator('video')), { timeout: 10000 }).toBeGreaterThan(1.5);

        const calls = progressCalls();
        expect(seenEvents).toContain('complete');
        expect([...calls].sort()).toEqual(['progress-1', 'progress-3-a', 'progress-3-b', 'progress-4']);
        // The two URLs at 3s are requested together, so their order is not checked
        expect(calls[0]).toBe('progress-1');
        expect(calls[3]).toBe('progress-4');
    });

    test('should not request a progress URL before the ad reaches its offset, also when paused', async ({ page }) => {
        const video = page.locator('video');
        const playPause = page.locator('.fluid_control_playpause').first();

        await startAd(page);
        await expect.poll(progressCalls).toEqual(['progress-1']);

        await playPause.click();
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
        const pausedAt = await getVideoCurrentTime(video);
        expect(pausedAt).toBeGreaterThanOrEqual(1);
        expect(pausedAt).toBeLessThan(3);

        // Longer than the time left until the 3s offset: only playback time may count
        await page.waitForTimeout(2500);
        expect(progressCalls()).toEqual(['progress-1']);

        await playPause.click();
        await expect.poll(progressCalls).toContain('progress-3-a');
        expect(await getVideoCurrentTime(video)).toBeGreaterThanOrEqual(3);
        expect(progressCalls().filter((name) => name === 'progress-1')).toHaveLength(1);
    });

    test('should not request the remaining progress URLs after the ad is skipped', async ({ page }) => {
        await startAd(page);
        const adDuration = await skipAd(page);
        await expect.poll(() => seenEvents).toContain('skip');

        // Let the content play past the last offset inside the ad (4s)
        await waitForVideoDurationChange(page, adDuration);
        await expect.poll(() => getVideoCurrentTime(page.locator('video')), { timeout: 15000 }).toBeGreaterThan(5);

        expect(progressCalls()).toContain('progress-1');
        expect(progressCalls()).not.toContain('progress-4');
        expect(seenEvents).not.toContain('complete');
    });
});
