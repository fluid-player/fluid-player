import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

/**
 * The player remembers the viewer's volume, mute, speed and theatre mode (in localStorage) for the next visit.
 * These tests check what that means for ads. Saving and restoring without ads isn't covered here.
 */
const AD = /ad_\w+\.mp4/;
const CONTENT = /content_60s\.mp4/;
const TRACKING_BASE = 'http://www.example.com/tracking/';
const VAST = '/static/e2e/vast_linear_user_tracking.xml';

const video = (page: Page) => page.locator('video');
const theatre = (page: Page) => page.locator('.fluid_video_wrapper.fluid_theatre_mode');

test.describe('remembered settings with ads', () => {
    let tracked: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        tracked = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route(`${TRACKING_BASE}*`, (route) => {
            tracked.push(route.request().url().replace(TRACKING_BASE, ''));
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });
    });

    const count = (event: string) => tracked.filter((name) => name === event).length;

    /** Open the player as a returning viewer, with the settings of an earlier visit */
    const openPlayer = async (
        page: Page,
        { remembered = {}, roll = 'preRoll', layout = {} }: { remembered?: object; roll?: string; layout?: object } = {}
    ) => {
        // Only on the first page load, so a second visit gets what the player saved
        await page.addInitScript((settings) => {
            if (!sessionStorage.getItem('visited')) {
                sessionStorage.setItem('visited', '1');
                Object.assign(localStorage, settings);
            }
        }, remembered);

        const params = new URLSearchParams({
            adList: JSON.stringify([{ roll, vastTag: VAST, ...(roll === 'midRoll' && { timer: 2 }) }]),
            layout: JSON.stringify(layout),
        });
        await page.goto(`/ads_remembered_settings.html?${params}`);
    };

    const play = (page: Page) => page.locator('.fluid_control_playpause').click();

    const waitForSource = async (page: Page, source: RegExp) => {
        await expect.poll(() => video(page).evaluate((element: HTMLVideoElement) => element.currentSrc), { timeout: 15000 })
            .toMatch(source);
        await waitForVideoToPlay(video(page));
    };

    const startAd = async (page: Page) => {
        await play(page);
        await waitForSource(page, AD);
        await expect.poll(() => count('impression')).toBeGreaterThan(0);
    };

    /** Jump to the last second of the ad (15 seconds), and wait for the content after it */
    const finishAd = async (page: Page) => {
        await video(page).evaluate((element: HTMLVideoElement) => {
            element.currentTime = element.duration - 1;
        });
        await waitForSource(page, CONTENT);
    };

    // The midRoll uses a slow speed, because at 2x the player can miss the second at which a midRoll has to start
    for (const { roll, speed } of [{ roll: 'preRoll', speed: 2 }, { roll: 'midRoll', speed: 0.5 }]) {
        test(`a ${roll} should play at the remembered volume, and the content after it too`, async ({ page }) => {
            await openPlayer(page, { roll, remembered: { fluidVolume: '0.4' } });
            await startAd(page);
            await expect(video(page)).toHaveJSProperty('volume', 0.4);
            await expect(video(page)).toHaveJSProperty('muted', false);

            await finishAd(page);
            await expect(video(page)).toHaveJSProperty('volume', 0.4);
        });

        test(`a ${roll} should play at normal speed, and not change the remembered speed`, async ({ page }) => {
            await openPlayer(page, { roll, remembered: { fluidSpeed: `${speed}` } });
            await expect(video(page)).toHaveJSProperty('playbackRate', speed);

            await startAd(page);
            await expect(video(page)).toHaveJSProperty('playbackRate', 1);

            await finishAd(page);
            expect(await page.evaluate(() => localStorage.getItem('fluidSpeed'))).toBe(`${speed}`);
        });
    }

    test('an ad should start muted for a viewer who muted before, without tracking a mute', async ({ page }) => {
        await openPlayer(page, { remembered: { fluidVolume: '0.4', fluidMute: 'true' } });
        await startAd(page);
        await expect(video(page)).toHaveJSProperty('muted', true);
        await expect(page.locator('.fluid_control_mute')).toHaveClass(/fluid_button_mute/);

        await finishAd(page);
        await expect(video(page)).toHaveJSProperty('muted', true);
        expect(count('mute')).toBe(0);
        expect(count('unmute')).toBe(0);
    });

    test('unmuting an ad should go back to the remembered volume, and be remembered', async ({ page }) => {
        await openPlayer(page, { remembered: { fluidVolume: '0.4', fluidMute: 'true' } });
        await startAd(page);
        await page.locator('.fluid_control_mute').click();
        await expect(video(page)).toHaveJSProperty('muted', false);
        await expect(video(page)).toHaveJSProperty('volume', 0.4);
        await expect.poll(() => count('unmute')).toBe(1);

        await page.reload();
        await startAd(page);
        await expect(video(page)).toHaveJSProperty('muted', false);
        await expect(video(page)).toHaveJSProperty('volume', 0.4);
    });

    test('muting an ad should be remembered for the ad of the next visit', async ({ page }) => {
        await openPlayer(page, { remembered: { fluidVolume: '0.4' } });
        await startAd(page);
        await page.locator('.fluid_control_mute').click();
        await expect(video(page)).toHaveJSProperty('muted', true);
        await expect.poll(() => count('mute')).toBe(1);

        await page.reload();
        tracked = [];
        await startAd(page);
        await expect(video(page)).toHaveJSProperty('muted', true);
        expect(count('mute')).toBe(0);
    });

    test('a volume chosen during an ad should be remembered for the ad of the next visit', async ({ page }) => {
        await openPlayer(page);
        await startAd(page);
        await page.locator('.fluid_control_volume_container').click();
        await expect.poll(() => video(page).evaluate((element: HTMLVideoElement) => element.volume)).toBeLessThan(0.9);
        const volume = await video(page).evaluate((element: HTMLVideoElement) => element.volume);
        expect(volume).toBeGreaterThan(0.1);

        await page.reload();
        await startAd(page);
        await expect(video(page)).toHaveJSProperty('volume', volume);
    });

    test('an ad should play in the remembered theatre mode, without tracking a playerExpand', async ({ page }) => {
        await openPlayer(page, { remembered: { fluidTheatre: 'true' } });
        await startAd(page);
        await expect(theatre(page)).toBeVisible();

        await finishAd(page);
        await expect(theatre(page)).toBeVisible();
        expect(count('playerExpand')).toBe(0);
    });

    test('theatre mode chosen during an ad should be remembered for the ad of the next visit', async ({ page }) => {
        await openPlayer(page);
        await startAd(page);
        await expect(theatre(page)).toHaveCount(0);
        await page.locator('.fluid_control_theatre').click();
        await expect(theatre(page)).toBeVisible();

        await page.reload();
        await startAd(page);
        await expect(theatre(page)).toBeVisible();
    });

    test('an ad should ignore the remembered settings when persistentSettings is off', async ({ page }) => {
        await openPlayer(page, {
            remembered: { fluidVolume: '0.4', fluidMute: 'true', fluidSpeed: '2', fluidTheatre: 'true' },
            layout: { persistentSettings: { volume: false, speed: false, theatre: false } },
        });
        await startAd(page);
        await expect(video(page)).toHaveJSProperty('volume', 1);
        await expect(video(page)).toHaveJSProperty('muted', false);
        await expect(theatre(page)).toHaveCount(0);

        await finishAd(page);
        await expect(video(page)).toHaveJSProperty('volume', 1);
        await expect(video(page)).toHaveJSProperty('playbackRate', 1);
    });

    test('ads and content should still play when the browser blocks localStorage', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.addInitScript(() => {
            Object.defineProperty(window, 'localStorage', {
                get() {
                    throw new DOMException('Access is denied for this document.', 'SecurityError');
                },
            });
        });

        // Not openPlayer: there is nothing to remember here
        await page.goto(`/ads_remembered_settings.html?adList=${encodeURIComponent(JSON.stringify([{ roll: 'preRoll', vastTag: VAST }]))}`);
        await startAd(page);
        await page.locator('.fluid_control_mute').click();
        await expect(video(page)).toHaveJSProperty('muted', true);

        await finishAd(page);
        await expect(video(page)).toHaveJSProperty('muted', true);
        expect(errors).toEqual([]);
    });
});
