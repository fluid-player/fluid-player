import { test, expect, Page } from '@playwright/test';

/**
 * VAST 4.0 "VAST Wrapper Ads" (~p.20): what happens when a wrapper doesn't lead to an ad.
 * - fallbackOnNoAd: whether a stand-alone ad of the same response may replace the failed wrapper
 * - followAdditionalWrappers: whether wrappers returned by this wrapper may be followed
 * - endless wrapper chains have to be cut off by the player
 */
const CONTENT = '/static/media/content_60s.mp4';

/** Starts the player with the given VAST, and records the tracking pixels and VAST files that get requested */
async function playWithVast(page: Page, vast: string) {
    const tracked: string[] = [];
    const vastRequests: string[] = [];

    page.on('request', (request) => {
        const { pathname } = new URL(request.url());
        if (request.resourceType() === 'xhr' && pathname.endsWith('.xml')) {
            vastRequests.push(pathname);
        }
    });
    await page.route('**/e2e-track/**', async (route) => {
        tracked.push(new URL(route.request().url()).pathname.replace('/e2e-track/', ''));
        await route.fulfill({ status: 200, contentType: 'image/gif', body: '' });
    });

    await page.goto(`/ads_wrapper_fallback.html?vast=${vast}`);
    await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();

    return { tracked, vastRequests };
}

async function expectPlaying(page: Page, path: string, timeout = 10000) {
    await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => (
        !video.paused && video.currentTime > 0 ? new URL(video.currentSrc).pathname : null
    )), { timeout }).toBe(path);
}

test.describe('vast wrapper fallback and limits', () => {

    for (const [reason, vast] of [
        ['has no ad', 'vast_wrapper_fallback_no_ad'],
        ['fails with an HTTP error', 'vast_wrapper_fallback_http_error'],
    ]) {
        test(`fallbackOnNoAd="true": plays the stand-alone ad when the wrapped response ${reason}`, async ({ page }) => {
            const { tracked } = await playWithVast(page, `/static/e2e/${vast}.xml`);

            await expectPlaying(page, '/static/media/ad_5s.mp4');
            await expect.poll(() => tracked).toEqual(['standalone/impression']);

            // Only the fallback plays, then the content: not the rest of the pod, and nothing is tracked for the wrapper
            await expectPlaying(page, CONTENT, 20000);
            expect(tracked).toEqual(['standalone/impression']);
        });
    }

    test('fallbackOnNoAd="false": continues with the next ad in the pod instead of the stand-alone ad', async ({ page }) => {
        const { tracked } = await playWithVast(page, '/static/e2e/vast_wrapper_no_fallback.xml');

        await expectPlaying(page, '/static/media/ad_pod_2of3.mp4');
        await expect.poll(() => tracked).toEqual(['pod/impression']);

        await expectPlaying(page, CONTENT, 20000);
        expect(tracked).toEqual(['pod/impression']);
    });

    test('followAdditionalWrappers="false": does not follow a second wrapper and plays the content', async ({ page }) => {
        const { tracked, vastRequests } = await playWithVast(page, '/static/e2e/vast_wrapper_follow_disabled.xml');

        await expectPlaying(page, CONTENT);

        // The wrapped response is loaded, but the wrapper inside of it is not followed to its InLine ad
        expect(vastRequests).toEqual([
            '/static/e2e/vast_wrapper_follow_disabled.xml',
            '/static/e2e/vast_wrapper_chain_middle.xml',
        ]);
        expect(tracked).toEqual([]);
    });

    test('a wrapper that points to itself is cut off and the content plays', async ({ page }) => {
        const { vastRequests } = await playWithVast(page, '/static/vast_wrapper_cyclical.xml');

        await expectPlaying(page, CONTENT);

        // Wrappers were followed, but no more than the 5 the spec recommends as a maximum
        const redirects = vastRequests.length - 1;
        expect(redirects).toBeGreaterThan(0);
        expect(redirects).toBeLessThanOrEqual(5);

        // Nothing keeps on requesting in the background
        await page.waitForTimeout(1000);
        expect(vastRequests).toHaveLength(redirects + 1);
    });
});
