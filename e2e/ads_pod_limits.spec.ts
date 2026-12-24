import { test, expect, Page } from '@playwright/test';
import { setVideoCurrentTime } from './functions/video';

/**
 * VAST 4.0 Ad Pods and Ad Buffets: which ads of a response are played, and how the player goes from one ad to the next.
 * - Ads with a "sequence" are a pod: played back to back. Ads without one are stand-alone: only one gets played
 * - maxTotalQuantity and maxTotalDuration (seconds) are options of Fluid Player, for the publisher to limit a pod
 * - Wrapper allowMultipleAds: whether a wrapper may return a pod, or only a single stand-alone ad
 */
const CONTENT = 'content_60s.mp4';
const POD_1 = 'ad_pod_1of3.mp4';
const POD_2 = 'ad_pod_2of3.mp4';
const POD_3 = 'ad_pod_3of3.mp4';
const STANDALONE = 'ad_5s.mp4';

/** Starts the player, and records the files it plays and the tracking URLs it requests, both in order */
async function playWithAd(page: Page, ad: Record<string, unknown> = {}) {
    const played: string[] = [];
    const tracked: string[] = [];

    await page.route('**/e2e-track/**', async (route) => {
        tracked.push(new URL(route.request().url()).pathname.replace('/e2e-track/', ''));
        await route.fulfill({ status: 200, contentType: 'image/gif', body: '' });
    });
    await page.exposeFunction('reportPlaying', (file: string) => {
        if (played[played.length - 1] !== file) {
            played.push(file);
        }
    });
    await page.addInitScript(() => {
        // Media events don't bubble, but they can be captured
        document.addEventListener('playing', (event) => {
            const { currentSrc } = event.target as HTMLVideoElement;
            (window as any).reportPlaying(new URL(currentSrc).pathname.split('/').pop());
        }, true);
    });

    await page.goto(`/ads_pod_limits.html?ad=${encodeURIComponent(JSON.stringify(ad))}`);
    await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();

    return { played, tracked };
}

test.describe('VAST ad pod limits and transitions', () => {
    // Up to three 3s ads play in full before the content
    test.slow();

    test('maxTotalQuantity: should play the first ads of the sequence and drop the rest', async ({ page }) => {
        const { played, tracked } = await playWithAd(page, { maxTotalQuantity: 2 });

        await expect.poll(() => played, { timeout: 30000 }).toEqual([POD_1, POD_2, CONTENT]);
        expect(tracked).toEqual(['pod1/impression', 'pod1/complete', 'pod2/impression', 'pod2/complete']);
    });

    test('maxTotalDuration: should drop an ad that is longer than the limit and play the others', async ({ page }) => {
        // Ads of 3, 15 and 3 seconds
        const { played, tracked } = await playWithAd(page, {
            vastTag: '/static/e2e/vast_pod_long_ad.xml',
            maxTotalDuration: 10,
        });

        await expect.poll(() => played, { timeout: 30000 }).toEqual([POD_1, POD_3, CONTENT]);
        expect(tracked).toEqual(['pod1/impression', 'pod1/complete', 'pod3/impression', 'pod3/complete']);
    });

    test('should play the rest of the pod when the media file of one ad is missing', async ({ page }) => {
        const { played, tracked } = await playWithAd(page, { vastTag: '/static/e2e/vast_pod_missing_media.xml' });

        await expect.poll(() => played, { timeout: 30000 }).toEqual([POD_1, POD_3, CONTENT]);
        expect(tracked).toEqual(['pod1/impression', 'pod1/complete', 'pod3/impression', 'pod3/complete']);
    });

    test('should only skip the current ad, and give the next one its own skip countdown', async ({ page }) => {
        const { played, tracked } = await playWithAd(page, { maxTotalQuantity: 2 });
        const skipButton = page.locator('.skip_button');

        await skipButton.locator('.js-skipHref').click();

        await expect.poll(() => played).toEqual([POD_1, POD_2]);
        await expect(skipButton).toHaveCount(1);
        await expect(skipButton).toHaveText('Skip ad in 1');
        await skipButton.locator('.js-skipHref').click();

        await expect.poll(() => played).toEqual([POD_1, POD_2, CONTENT]);
        await expect(skipButton).toHaveCount(0);
        expect(tracked).toEqual(['pod1/impression', 'pod1/skip', 'pod2/impression', 'pod2/skip']);
    });

    test('should open the landing page of the ad that is playing, not of the previous one', async ({ page, context }) => {
        await context.route('**/e2e-landing/**', (route) => route.fulfill({ contentType: 'text/html', body: 'landing' }));
        const { played, tracked } = await playWithAd(page);

        await page.locator('.skip_button .js-skipHref').click();
        await expect.poll(() => played).toEqual([POD_1, POD_2]);
        await expect(page.locator('.vast_clickthrough_layer')).toHaveCount(1);

        const popupPromise = page.waitForEvent('popup');
        await page.locator('.vast_clickthrough_layer').click();
        await expect(await popupPromise).toHaveURL(/\/e2e-landing\/pod2$/);

        await expect.poll(() => tracked).toEqual(['pod1/impression', 'pod1/skip', 'pod2/impression', 'pod2/click']);
    });

    test('should play a whole pod as a midRoll and then continue the content', async ({ page }) => {
        const { played } = await playWithAd(page, { roll: 'midRoll', timer: 8, maxTotalQuantity: 2 });
        const video = page.locator('video');

        // The VAST is requested 5 seconds before the timer
        await expect.poll(() => played).toEqual([CONTENT]);
        await setVideoCurrentTime(video, 2);

        await expect.poll(() => played, { timeout: 40000 }).toEqual([CONTENT, POD_1, POD_2, CONTENT]);

        // Around the midRoll, not from the start and not at the position of the ad
        await expect.poll(() => video.evaluate((vid: HTMLVideoElement) => vid.currentTime)).toBeGreaterThan(5);
        await expect(page.locator('.vast_clickthrough_layer, .skip_button, .ad_countdown')).toHaveCount(0);
    });

    test('should show an overlay at the end of the pod over the content', async ({ page }) => {
        const { played, tracked } = await playWithAd(page, { vastTag: '/static/e2e/vast_pod_overlay_last.xml' });
        const overlay = page.locator('.fluid_nonLinear_ad img');

        await expect.poll(() => played).toEqual([POD_1]);
        await expect(overlay).toHaveCount(0);

        await expect(overlay).toBeVisible({ timeout: 15000 });
        expect(played).toEqual([POD_1, CONTENT]);
        await expect.poll(() => tracked).toEqual(['pod1/impression', 'pod1/complete', 'overlay/impression']);
    });

    test('should only play the first ad when none of the ads has a sequence', async ({ page }) => {
        const { played, tracked } = await playWithAd(page, { vastTag: '/static/e2e/vast_pod_buffet.xml' });

        await expect.poll(() => played, { timeout: 30000 }).toEqual([POD_1, CONTENT]);
        expect(tracked).toEqual(['first/impression', 'first/complete']);
    });

    test('allowMultipleAds="true": should play the pod a wrapper returns, and track the wrapper', async ({ page }) => {
        const { played, tracked } = await playWithAd(page, { vastTag: '/static/e2e/vast_pod_wrapper_multiple.xml' });

        await expect.poll(() => played, { timeout: 30000 }).toEqual([POD_1, POD_2, POD_3, CONTENT]);
        expect(tracked).toContain('wrapper/impression');
        expect(tracked.filter((url) => url.startsWith('pod'))).toEqual([
            'pod1/impression', 'pod1/complete',
            'pod2/impression', 'pod2/complete',
            'pod3/impression', 'pod3/complete',
        ]);
    });

    test('allowMultipleAds="false": should play the stand-alone ad instead of the pod', async ({ page }) => {
        const { played, tracked } = await playWithAd(page, { vastTag: '/static/e2e/vast_pod_wrapper_single.xml' });

        await expect.poll(() => played, { timeout: 30000 }).toEqual([STANDALONE, CONTENT]);
        expect(tracked).toEqual(['wrapper/impression', 'standalone/impression', 'standalone/complete']);
    });
});
