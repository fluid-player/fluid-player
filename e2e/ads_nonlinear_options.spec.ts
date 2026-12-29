import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, setVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * adList options for how a non-linear (overlay) ad is shown: `vAlign`, `size` and `nonLinearDuration`.
 * Without them, the player uses the NonLinear attributes from the VAST (width, height, minSuggestedDuration),
 * and without those the size of the image and 15 seconds.
 */
const TRACKING_BASE = 'http://www.example.com/nonlinear/';
const NO_DIMENSIONS = '/static/e2e/vast_nonlinear_no_dimensions.xml'; // 728x90 image

test.describe('VAST non-linear (overlay) ad display options', () => {
    let seen: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        seen = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.route('http://www.example.com/**', (route) => {
            seen.push(route.request().url().replace(TRACKING_BASE, ''));
            return route.fulfill({ status: 200, body: '' });
        });
    });

    const play = async (page: Page, options: Record<string, string> = {}) => {
        await page.goto(`/ads_nonlinear_options.html?${new URLSearchParams(options)}`);
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
        await waitForVideoToPlay(page.locator('video'));
    };

    const overlay = (page: Page) => page.locator('.fluid_nonLinear_ad');

    const box = async (page: Page, selector: string) => {
        const rect = await page.locator(selector).boundingBox();
        expect(rect).not.toBeNull();
        return rect!;
    };

    /** The size the banner has on screen */
    const expectBannerSize = async (page: Page, width: number, height: number) => {
        await expect(overlay(page).locator('img')).toBeVisible();
        await expect.poll(async () => {
            const banner = await box(page, '.fluid_nonLinear_ad img');
            return [Math.round(banner.width), Math.round(banner.height)];
        }).toEqual([width, height]);
    };

    /** Content time at which the overlay is removed. Measured in the page, so a slow test runner doesn't matter */
    const contentTimeWhenRemoved = async (page: Page, timeout: number) => {
        await expect(overlay(page)).toBeVisible();
        const handle = await page.waitForFunction(
            () => !document.querySelector('.fluid_nonLinear_ad') && document.querySelector('video')!.currentTime,
            undefined,
            { timeout }
        );
        return await handle.jsonValue() as number;
    };

    for (const vAlign of [undefined, 'top', 'middle', 'bottom']) {
        test(`vAlign: should show the overlay at the ${vAlign ?? 'bottom by default'}`, async ({ page }) => {
            await play(page, vAlign ? { vAlign } : {});
            await expectBannerSize(page, 480, 90);

            const player = await box(page, 'video');
            const ad = await box(page, '.fluid_nonLinear_ad');
            const spaceAbove = ad.y - player.y;
            const spaceBelow = player.y + player.height - (ad.y + ad.height);

            if (vAlign === 'top') {
                expect(spaceAbove).toBeGreaterThanOrEqual(0);
                expect(spaceAbove).toBeLessThan(player.height * 0.1);
            } else if (vAlign === 'middle') {
                expect(Math.abs(spaceAbove - spaceBelow)).toBeLessThanOrEqual(2);
            } else {
                expect(spaceBelow).toBeLessThan(player.height * 0.1);
                // The progress bar and the buttons below it stay free
                const progressBar = await box(page, '.fluid_controls_progress_container');
                expect(ad.y + ad.height).toBeLessThanOrEqual(progressBar.y);
            }

            // Always centred horizontally
            expect(Math.abs((ad.x + ad.width / 2) - (player.x + player.width / 2))).toBeLessThanOrEqual(2);
        });
    }

    test('size: should replace the dimensions from the VAST', async ({ page }) => {
        await play(page, { size: '300x250' });
        await expectBannerSize(page, 300, 250);
    });

    test('size: an unsupported value should drop the ad and play the content', async ({ page }) => {
        const vastRequests: string[] = [];
        page.on('request', (request) => {
            if (request.url().includes('vast_nonlinear')) {
                vastRequests.push(request.url());
            }
        });

        await play(page, { size: '480x90' });
        await expect.poll(() => getVideoCurrentTime(page.locator('video')), { timeout: 10000 }).toBeGreaterThan(3);

        await expect(overlay(page)).toHaveCount(0);
        expect(vastRequests).toEqual([]);
        expect(seen).toEqual([]);
    });

    test('should use the size of the image when the VAST has no dimensions', async ({ page }) => {
        await play(page, { vastTag: NO_DIMENSIONS });
        await expectBannerSize(page, 728, 90);
    });

    test('should scale a banner that is wider than the player down to fit, in proportion', async ({ page }) => {
        await page.setViewportSize({ width: 420, height: 600 });
        await play(page, { size: '728x90' });
        await expect(overlay(page).locator('img')).toBeVisible();

        const player = await box(page, 'video');
        const banner = await box(page, '.fluid_nonLinear_ad img');
        expect(player.width).toBeLessThan(728);
        expect(banner.x).toBeGreaterThanOrEqual(player.x);
        expect(banner.x + banner.width).toBeLessThanOrEqual(player.x + player.width);
        expect(banner.width).toBeGreaterThan(player.width * 0.9);
        expect(Math.abs(banner.height - banner.width * 90 / 728)).toBeLessThanOrEqual(1);
    });

    test('nonLinearDuration: should replace the minSuggestedDuration from the VAST', async ({ page }) => {
        // The VAST says 6 seconds
        await play(page, { nonLinearDuration: '3' });
        const removedAt = await contentTimeWhenRemoved(page, 15000);

        expect(removedAt).toBeGreaterThanOrEqual(2.5);
        expect(removedAt).toBeLessThan(5.5);
        await expect.poll(() => seen).toContain('complete');
        expect(seen).not.toContain('close');
    });

    test('should show the overlay for 15 seconds when no duration is set at all', async ({ page }) => {
        await play(page, { vastTag: NO_DIMENSIONS });
        await expect(overlay(page)).toBeVisible();
        // The duration is counted in content time, so there is no need to wait for all of it
        await setVideoCurrentTime(page.locator('video'), 12);
        const removedAt = await contentTimeWhenRemoved(page, 15000);

        expect(removedAt).toBeGreaterThanOrEqual(14.5);
        expect(removedAt).toBeLessThan(17.5);
        await expect.poll(() => seen).toContain('complete');
        expect(seen).not.toContain('close');
    });
});
