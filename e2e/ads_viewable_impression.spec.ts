import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

// VAST 4.0 spec reference: IAB VAST 4.0, "ViewableImpression" (Viewable, NotViewable, ViewUndetermined).
// A video ad is viewable once at least 50% of it has been on screen for 2 seconds of playback (MRC/IAB).
const TRACKING_BASE = 'http://www.example.com/viewability/';
const PLAYER_HEIGHT = 360;

test.describe('VAST ViewableImpression', () => {
    let seenEvents: string[];

    // Counts are only compared with each other: every URL is currently requested twice (FP-496)
    const trackingCalls = (name: string) => seenEvents.filter((e) => e === name).length;

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        seenEvents = [];

        await page.route(`${TRACKING_BASE}*`, (route) => {
            seenEvents.push(route.request().url().replace(TRACKING_BASE, ''));
            return route.fulfill({ status: 200, body: '' });
        });
    });

    /** Scroll until the given fraction of the player shows at the bottom of the viewport */
    const showPlayerPart = (page: Page, fraction: number) =>
        page.locator('#fluid_video_wrapper_fluid-player-e2e-case').evaluate((wrapper, visibleHeight) => {
            const top = wrapper.getBoundingClientRect().top + window.scrollY;
            window.scrollTo(0, top - window.innerHeight + visibleHeight);
        }, fraction * PLAYER_HEIGHT);

    // Started through the API, because a click would scroll the player into view
    const startAd = async (page: Page) => {
        await page.evaluate('instance.play()');
        // The ad (not the content) must be the one playing
        await expect.poll(() => trackingCalls('start')).toBeGreaterThan(0);
        await waitForVideoToPlay(page.locator('video'));
    };

    const waitForAdTime = (page: Page, time: number) =>
        expect.poll(() => getVideoCurrentTime(page.locator('video')), { timeout: 15000 }).toBeGreaterThan(time);

    test('should request every Viewable URL after the impression when the ad is on screen, and not again', async ({ page }) => {
        await page.goto('/ads_viewable_impression.html');
        await showPlayerPart(page, 1);
        await startAd(page);

        await expect.poll(() => trackingCalls('viewable')).toBeGreaterThan(0);
        await expect.poll(() => trackingCalls('viewable-second')).toBeGreaterThan(0);
        expect(seenEvents.indexOf('impression')).toBeGreaterThanOrEqual(0);
        expect(seenEvents.indexOf('impression')).toBeLessThan(seenEvents.indexOf('viewable'));

        // Not requested again while the ad stays on screen
        await waitForAdTime(page, 3);
        const calls = trackingCalls('viewable');
        await waitForAdTime(page, 7);
        expect(trackingCalls('viewable')).toBe(calls);

        // A viewable ad must not be reported as anything else
        expect(trackingCalls('not-viewable')).toBe(0);
        expect(trackingCalls('view-undetermined')).toBe(0);
    });

    test('should not request the Viewable URL while the ad is off screen, only once it is scrolled into view', async ({ page }) => {
        await page.goto('/ads_viewable_impression.html');
        await startAd(page);

        await waitForAdTime(page, 5);
        expect(trackingCalls('impression')).toBeGreaterThan(0);
        expect(trackingCalls('viewable')).toBe(0);

        await showPlayerPart(page, 1);
        await expect.poll(() => trackingCalls('viewable')).toBeGreaterThan(0);
    });

    test('should not count the ad as viewable when less than half of it is on screen', async ({ page }) => {
        await page.goto('/ads_viewable_impression.html');
        await showPlayerPart(page, 0.4);
        await startAd(page);

        await waitForAdTime(page, 5);
        expect(trackingCalls('viewable')).toBe(0);

        await showPlayerPart(page, 0.6);
        await expect.poll(() => trackingCalls('viewable')).toBeGreaterThan(0);
    });

    test('should not count the time the ad is paused', async ({ page }) => {
        await page.goto('/ads_viewable_impression.html');
        await showPlayerPart(page, 1);
        // Pause as soon as the ad starts, well before the 2 seconds
        await page.locator('video').evaluate((video: HTMLVideoElement) => {
            video.addEventListener('timeupdate', function pauseAd() {
                if (video.currentTime > 0 && video.duration < 20) {
                    video.removeEventListener('timeupdate', pauseAd);
                    video.pause();
                }
            });
        });
        await page.evaluate('instance.play()');
        await expect.poll(() => trackingCalls('start')).toBeGreaterThan(0);
        await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);

        await page.waitForTimeout(3000);
        expect(await getVideoCurrentTime(page.locator('video'))).toBeLessThan(1);
        expect(trackingCalls('viewable')).toBe(0);

        await page.evaluate('instance.play()');
        await expect.poll(() => trackingCalls('viewable')).toBeGreaterThan(0);
    });

    test('should also request the Viewable URL of a wrapper', async ({ page }) => {
        await page.goto('/ads_viewable_impression.html?wrapper=1');
        await showPlayerPart(page, 1);
        await startAd(page);

        await expect.poll(() => trackingCalls('wrapper-viewable')).toBeGreaterThan(0);
        await expect.poll(() => trackingCalls('viewable')).toBeGreaterThan(0);
    });
});
