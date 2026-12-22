import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * VPAID 2.0 non-linear (overlay) ad, driven by a scripted creative (test/static/e2e/vpaid_nonlinear_ad.js).
 * Unlike a linear VPAID ad (ads_vpaid_lifecycle.spec.ts), it is shown on top of the content, which keeps playing.
 *
 * IAB VAST 4.0 "Tracking" section and <NonLinearAds>: the tracking URLs must be requested when the creative
 * reports the matching VPAID event.
 */

type VpaidCall = { name: string, args: unknown[] };

const VPAID_TIMEOUT = 3000; // the player's default vastOptions.vpaidTimeout

const overlay = (page: Page) => page.locator('.fluid_vpaidNonLinear_ad');
const banner = (page: Page) => page.frameLocator('.fluid_vpaid_nonlinear_slot_iframe').locator('#vpaid-banner');

const getVpaidCalls = (page: Page): Promise<VpaidCall[]> =>
    page.evaluate(() => (window as any).__vpaidCalls ?? []);

const getVpaidCallNames = async (page: Page) => (await getVpaidCalls(page)).map((call) => call.name);

const emitVpaidEvent = (page: Page, eventName: string, ...args: unknown[]) =>
    page.evaluate(([name, eventArgs]) => (window as any).__vpaidEmit(name, ...(eventArgs as unknown[])), [eventName, args] as const);

/** Records the tracking URLs that get requested, starts the content and waits for the overlay to start */
async function startOverlay(page: Page, query = ''): Promise<string[]> {
    const hits: string[] = [];
    await page.context().route('http://www.example.com/**', async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname.startsWith('/vpaid/')) {
            hits.push(pathname.replace('/vpaid/', ''));
        }
        await route.fulfill({ status: 200, contentType: 'text/html', body: '' });
    });

    await page.goto(`/ads_vpaid_nonlinear.html${query}`);
    await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();

    // creativeView is requested on AdStarted, the last step of the VPAID start sequence
    await expect.poll(() => hits, { timeout: 10000 }).toEqual(['creativeView']);
    await expect(banner(page)).toBeVisible();
    await waitForVideoToPlay(page.locator('video'));

    // From here on the content must not be reloaded, moved or paused by the ad
    await page.locator('video').evaluate((video) => {
        (window as any).__contentInterruptions = [];
        ['emptied', 'seeking', 'pause'].forEach((eventName) => {
            video.addEventListener(eventName, () => (window as any).__contentInterruptions.push(eventName));
        });
    });

    return hits;
}

/** The content is playing, still advances, and was never interrupted since the overlay started */
async function expectContentUninterrupted(page: Page) {
    const video = page.locator('video');
    const time = await getVideoCurrentTime(video);
    await expect.poll(() => getVideoCurrentTime(video)).toBeGreaterThan(time + 0.5);
    expect(await video.evaluate((v: HTMLVideoElement) => v.currentSrc)).toContain('content_60s.mp4');
    expect(await page.evaluate(() => (window as any).__contentInterruptions)).toEqual([]);
}

test.describe('VPAID non-linear (overlay) ad', () => {

    for (const roll of ['preRoll', 'midRoll']) {
        test(`${roll}: should start the creative in VPAID order and show it over the playing content`, async ({ page }) => {
            await startOverlay(page, `?roll=${roll}`);

            const calls = await getVpaidCalls(page);
            expect(calls.map((call) => call.name)).toEqual(['handshakeVersion', 'initAd', 'startAd']);

            // initAd receives the size from the VAST <NonLinear>, the view mode and the VAST <AdParameters>
            expect(calls[1].args).toEqual([480, 90, 'normal', '{"campaign":"e2e"}']);

            // The banner is rendered at that size, inside the video
            const bannerBox = (await banner(page).boundingBox())!;
            const videoBox = (await page.locator('video').boundingBox())!;
            expect(Math.round(bannerBox.width)).toBe(480);
            expect(Math.round(bannerBox.height)).toBe(90);
            expect(bannerBox.y).toBeGreaterThanOrEqual(videoBox.y);
            expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(videoBox.y + videoBox.height);

            await expectContentUninterrupted(page);
        });
    }

    test('should request each tracking URL once when the creative reports the matching event', async ({ page }) => {
        const hits = await startOverlay(page);
        const expected = ['creativeView'];

        for (const [vpaidEvent, trackingEvent] of [
            ['AdImpression', 'impression'],
            ['AdVideoStart', 'start'],
            ['AdVideoFirstQuartile', 'firstQuartile'],
            ['AdVideoMidpoint', 'midpoint'],
            ['AdVideoThirdQuartile', 'thirdQuartile'],
            ['AdVideoComplete', 'complete'],
            ['AdUserAcceptInvitation', 'acceptInvitation'],
            ['AdUserMinimize', 'collapse'],
        ]) {
            await emitVpaidEvent(page, vpaidEvent);
            expected.push(trackingEvent);
            await expect.poll(() => hits).toEqual(expected);
        }

        // None of these end the ad: that's up to the creative
        await expect(banner(page)).toBeVisible();
        await expectContentUninterrupted(page);
        expect(hits).toEqual(expected);
    });

    test('AdClickThru should open the ClickThrough page and track the click, while the content keeps playing', async ({ page, context }) => {
        const hits = await startOverlay(page);

        const popup = context.waitForEvent('page');
        await emitVpaidEvent(page, 'AdClickThru', '', '1', true);
        await (await popup).waitForURL('http://www.example.com/landing');
        await expect.poll(() => hits).toEqual(['creativeView', 'clickTracking']);
        expect(await getVpaidCallNames(page)).toEqual(['handshakeVersion', 'initAd', 'startAd', 'pauseAd']);

        // The paused creative answered, so the VPAID timeout must not end the ad
        await page.waitForTimeout(VPAID_TIMEOUT + 500);
        await expect(banner(page)).toBeVisible();
        await expectContentUninterrupted(page);
        expect(hits).toEqual(['creativeView', 'clickTracking']);
    });

    test('close button should stop the creative, remove the overlay and track the close', async ({ page }) => {
        const hits = await startOverlay(page);

        await overlay(page).locator('.close_button').click();
        await expect(overlay(page)).toHaveCount(0);
        await expect(page.locator('.fluid_vpaid_iframe')).toHaveCount(0);
        await expect.poll(() => hits).toEqual(['creativeView', 'close']);
        expect(await getVpaidCallNames(page)).toEqual(['handshakeVersion', 'initAd', 'startAd', 'stopAd']);

        await expectContentUninterrupted(page);
        expect(hits).toEqual(['creativeView', 'close']);
    });

    test('nonLinearDuration should remove the overlay after that many seconds and track complete, not close', async ({ page }) => {
        const hits = await startOverlay(page, '?nonLinearDuration=4');

        // Shown at 2s, so it stays until 6s
        await expect(overlay(page)).toHaveCount(0, { timeout: 10000 });
        const removedAt = await getVideoCurrentTime(page.locator('video'));
        expect(removedAt).toBeGreaterThanOrEqual(6);
        expect(removedAt).toBeLessThan(8);

        await expect.poll(() => hits).toEqual(['creativeView', 'complete']);
        await expectContentUninterrupted(page);
        expect(hits).toEqual(['creativeView', 'complete']);
    });
});
