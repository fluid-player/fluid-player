import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

/**
 * vastOptions.vastAdvanced: the callbacks a publisher can set to follow the ads on the page.
 * They are a Fluid Player option, not part of the VAST spec.
 */
const LOADED = 'vastLoadedCallback';
const NO_VAST = 'noVastVideoCallback';
const SKIPPED = 'vastVideoSkippedCallback';
const ENDED = 'vastVideoEndedCallback';

const LINEAR = '/static/e2e/vast_wrapper_chain_inline.xml';
const SKIPPABLE = '/static/vast_linear_skip_skippable.xml';
const NO_AD = '/static/vast_no_ad.xml';

const CONTENT_MEDIA = 'content_60s.mp4';

/** Open the page and start the player. Without a vastTag there are no ads */
async function startPlayer(page: Page, params: { vastTag?: string, roll?: string, callbacks?: string } = {}): Promise<void> {
    // Stub the tracking URLs
    await page.route(/^http:\/\/(www\.example\.com|e2e-track\.test)\/|\/e2e-track\//, (route) =>
        route.fulfill({ status: 200, contentType: 'image/gif', body: '' }));

    await page.goto(`/ads_vast_callbacks.html?${new URLSearchParams(params)}`);
    await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
}

const getCallbacks = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).calledCallbacks);

async function expectPlaying(page: Page, media: string): Promise<void> {
    const video = page.locator('video');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentSrc.split('/').pop()), { timeout: 15000 }).toBe(media);
    await waitForVideoToPlay(video);
}

/** Wait until the content has played for a moment, so a callback that comes too late or twice is noticed */
async function expectContentToContinue(page: Page): Promise<void> {
    await expectPlaying(page, CONTENT_MEDIA);
    const video = page.locator('video');
    const start = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(start + 1);
}

test.describe('VAST callbacks (vastAdvanced)', () => {

    test('should call loaded before the ad and ended after it', async ({ page }) => {
        await startPlayer(page, { vastTag: LINEAR });

        await expectPlaying(page, 'ad_5s.mp4');
        expect(await getCallbacks(page)).toEqual([LOADED]);

        await expectContentToContinue(page);
        expect(await getCallbacks(page)).toEqual([LOADED, ENDED]);
    });

    test('should call skipped and then ended when the viewer skips the ad', async ({ page }) => {
        await startPlayer(page, { vastTag: SKIPPABLE });

        const skipLink = page.locator('.skip_button .js-skipHref');
        await expect(skipLink).toBeVisible({ timeout: 15000 });
        expect(await getCallbacks(page)).toEqual([LOADED]);

        await skipLink.click();

        await expectContentToContinue(page);
        expect(await getCallbacks(page)).toEqual([LOADED, SKIPPED, ENDED]);
    });

    test('should call loaded and ended once for a whole ad pod', async ({ page }) => {
        await startPlayer(page, { vastTag: '/static/e2e/vast_ad_pod_linear.xml' });

        await expectPlaying(page, 'ad_pod_1of3.mp4');
        expect(await getCallbacks(page)).toEqual([LOADED]);

        await expectPlaying(page, 'ad_pod_2of3.mp4');
        expect(await getCallbacks(page)).toEqual([LOADED]);

        await expectContentToContinue(page);
        expect(await getCallbacks(page)).toEqual([LOADED, ENDED]);
    });

    test('should call loaded and ended for a midRoll', async ({ page }) => {
        // noVastVideoCallback is left out: it is also called when the content starts, although there is a midRoll
        const callbacks = [LOADED, SKIPPED, ENDED].join();
        await startPlayer(page, { vastTag: LINEAR, roll: 'midRoll', callbacks });

        await expectPlaying(page, 'ad_5s.mp4');
        expect(await getCallbacks(page)).toEqual([LOADED]);

        await expectContentToContinue(page);
        expect(await getCallbacks(page)).toEqual([LOADED, ENDED]);
    });

    test('should call loaded and ended for a VPAID ad', async ({ page }) => {
        await startPlayer(page, { vastTag: '/static/e2e/vpaid_lifecycle.xml' });

        // The creative has no media of its own, so its slot shows that the ad is playing
        await expect(page.locator('.fluid_vpaid_slot')).toBeAttached();
        expect(await getCallbacks(page)).toEqual([LOADED]);

        await expect(page.locator('.fluid_vpaid_slot')).toHaveCount(0);
        await expectContentToContinue(page);
        expect(await getCallbacks(page)).toEqual([LOADED, ENDED]);
    });

    for (const { name, vastTag } of [
        { name: 'has no ad', vastTag: NO_AD },
        { name: 'returns an HTTP error', vastTag: '/static/e2e/does_not_exist.xml' },
    ]) {
        test(`should call noVast once, and not loaded, when the VAST ${name}`, async ({ page }) => {
            // vastVideoEndedCallback is left out: it is also called here, although no ad was played
            const callbacks = [LOADED, NO_VAST, SKIPPED].join();
            await startPlayer(page, { vastTag, callbacks });

            await expectContentToContinue(page);
            expect(await getCallbacks(page)).toEqual([NO_VAST]);
        });
    }

    test('should only call noVast, once, when no ads are configured', async ({ page }) => {
        await startPlayer(page);
        await expectContentToContinue(page);

        // Pausing and resuming is not a new start
        await page.evaluate(() => (window as any).instance.pause());
        await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
        await page.evaluate(() => (window as any).instance.play());

        await expectContentToContinue(page);
        expect(await getCallbacks(page)).toEqual([NO_VAST]);
    });

    // FP-195: setting only some of the callbacks used to break the ad
    test('should play and skip the ad when only the skipped callback is set', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await startPlayer(page, { vastTag: SKIPPABLE, callbacks: SKIPPED });

        await expectPlaying(page, 'ad_15s.mp4');
        await page.locator('.skip_button .js-skipHref').click({ timeout: 15000 });

        await expectContentToContinue(page);
        expect(await getCallbacks(page)).toEqual([SKIPPED]);
        expect(errors).toEqual([]);
    });

    test('should play the content without an ad when only the loaded callback is set', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await startPlayer(page, { vastTag: NO_AD, callbacks: LOADED });

        await expectContentToContinue(page);
        expect(await getCallbacks(page)).toEqual([]);
        expect(errors).toEqual([]);
    });
});
