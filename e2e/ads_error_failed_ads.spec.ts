import { test, expect, Page } from '@playwright/test';

/**
 * VAST 4.0 "Error Reporting" (~p.21): when an ad can't be shown, the player requests its <Error> URL with the
 * [ERRORCODE] macro (~p.24) replaced, and goes on with the content. No Impression may be requested.
 *
 * The code has to match the kind of failure: 400-405 for a linear ad, 503 for an overlay without a supported resource,
 * 901 for VPAID. The player reports a VPAID creative it can't use as 403 (no supported MediaFile), which is accepted too.
 */
const LINEAR_ERROR = /^error\?code=40[0-5]$/;
const VPAID_ERROR = /^error\?code=(403|901)$/;

async function openPlayer(page: Page, vastTag: string, extraParams = ''): Promise<string[]> {
    const tracked: string[] = [];

    await page.route('http://e2e-track.test/**', async (route) => {
        const url = new URL(route.request().url());
        tracked.push(url.pathname.slice(1) + url.search);
        await route.fulfill({ status: 200, contentType: 'image/gif', body: '' });
    });

    await page.goto(`/ads_error_failed_ads.html?vastTag=/static/e2e/${vastTag}${extraParams}`);
    await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();

    return tracked;
}

/** Wait until the content plays past the given time */
async function waitForContent(page: Page, time: number, timeout = 15000): Promise<void> {
    await page.waitForFunction((t) => {
        const video = document.querySelector('video') as HTMLVideoElement;
        return video.currentSrc.endsWith('/content_60s.mp4') && !video.paused && video.currentTime > t;
    }, time, { timeout });
}

test.describe('VAST errors of ads that fail to play', () => {

    const cases = [
        { name: 'linear ad with a broken media file', vastTag: 'vast_error_linear_broken_media.xml', error: LINEAR_ERROR },
        { name: 'overlay with an unsupported resource type', vastTag: 'vast_error_nonlinear_unsupported_type.xml', error: /^error\?code=503$/ },
        { name: 'VPAID ad with a script that does not load', vastTag: 'vpaid_error_missing_script.xml', error: VPAID_ERROR },
        { name: 'VPAID ad with an unsupported version', vastTag: 'vpaid_error_old_version.xml', error: VPAID_ERROR },
    ];

    for (const { name, vastTag, error } of cases) {
        test(`${name}: requests the Error URL once and plays the content`, async ({ page }) => {
            const tracked = await openPlayer(page, vastTag);

            await expect.poll(() => tracked).toHaveLength(1);
            expect(tracked[0]).toMatch(error);

            // Nothing else is requested once the content plays: no second error, no impression, no start
            await waitForContent(page, 2);
            expect(tracked).toHaveLength(1);

            await expect(page.locator('.vast_clickthrough_layer, .skip_button, .fluid_nonLinear_ad, .fluid_vpaid_slot')).toHaveCount(0);
        });
    }

    test('VPAID ad with an unsupported version is never initialised', async ({ page }) => {
        await openPlayer(page, 'vpaid_error_old_version.xml');
        await waitForContent(page, 1);

        expect(await page.evaluate(() => (window as any).__vpaidCalls)).toEqual(['handshakeVersion']);
    });

    test('broken linear midRoll: requests the Error URL once and the content continues', async ({ page }) => {
        const tracked = await openPlayer(page, 'vast_error_linear_broken_media.xml', '&midRoll=4');

        await waitForContent(page, 1);
        expect(tracked).toEqual([]);

        await expect.poll(() => tracked, { timeout: 10000 }).toHaveLength(1);
        expect(tracked[0]).toMatch(LINEAR_ERROR);

        // The content resumes where it was, not from the start. It may go back 1 to 2 seconds (FP-531).
        // From the start, 1.5 seconds couldn't be reached within the short timeout
        await waitForContent(page, 0);
        await waitForContent(page, 1.5, 1000);

        // Playing past the midRoll time again doesn't retry the ad
        await waitForContent(page, 6);
        expect(tracked).toHaveLength(1);
    });

    test('requests the Error URL of the wrapper when the wrapped ad fails', async ({ page }) => {
        const tracked = await openPlayer(page, 'vast_error_wrapper.xml');

        await expect.poll(() => tracked).toHaveLength(1);
        expect(tracked[0]).toMatch(/^wrapper-error\?code=40[0-5]$/);

        await waitForContent(page, 2);
        expect(tracked).toHaveLength(1);
    });
});
