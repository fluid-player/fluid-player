import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

/**
 * Destroying a player with ads and creating a new one on the same page, like a site with its own navigation does.
 * The old player must stop its ad and the tracking of it, and the new one must play its ads from scratch.
 */
const LINEAR = '/static/vast_linear_e2e.xml'; // Ad of 5 seconds
const OVERLAY = '/static/vast_nonlinear_e2e.xml';
const VPAID = '/static/e2e/vpaid_lifecycle.xml';
const TRACKING_BASE = 'http://www.example.com/';

test.describe('destroying and re-creating a player with ads', () => {
    let tracking: string[];
    let vastRequests: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        tracking = [];
        vastRequests = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.route(`${TRACKING_BASE}**`, (route) => {
            tracking.push(route.request().url().replace(TRACKING_BASE, ''));
            return route.fulfill({ status: 200, body: '' });
        });
        page.on('request', (request) => {
            const { pathname } = new URL(request.url());
            if (pathname.endsWith('.xml')) {
                vastRequests.push(pathname);
            }
        });
    });

    const count = (event: string) => tracking.filter((name) => name === event).length;

    const open = (page: Page, ad: object) =>
        page.goto(`/ads_destroy.html?ad=${encodeURIComponent(JSON.stringify(ad))}`);

    const play = (page: Page) => page.locator('.fluid_controls_container .fluid_button_play').click();

    const waitForFile = async (page: Page, file: RegExp) => {
        await expect(page.locator('video')).toHaveJSProperty('paused', false, { timeout: 15000 });
        await expect.poll(
            () => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentSrc),
            { timeout: 15000 }
        ).toMatch(file);
        await waitForVideoToPlay(page.locator('video'));
    };

    const waitForAd = (page: Page) => waitForFile(page, /\/ad_5s\.mp4$/);
    const waitForContent = (page: Page) => waitForFile(page, /\/content_60s\.mp4$/);

    /** Destroy the player as soon as the video that is playing reaches the given time */
    const destroyAt = (page: Page, time: number) => page.evaluate((destroyTime) => new Promise<void>((resolve) => {
        const { video, instance } = window as any;
        const timer = setInterval(() => {
            if (video.currentTime >= destroyTime) {
                clearInterval(timer);
                (window as any).oldVideo = video;
                instance.destroy();
                resolve();
            }
        }, 20);
    }), time);

    /** The page only keeps a reference to the old <video>, which could still play without being visible */
    const expectNothingLeft = async (page: Page) => {
        await expect(page.locator('#target')).toBeEmpty();
        await expect(page.locator('video, iframe')).toHaveCount(0);
        expect(await page.evaluate(() => (window as any).oldVideo.paused)).toBe(true);
    };

    const recreate = (page: Page) => page.evaluate(() => (window as any).createPlayer());

    test('should stop a linear ad and its tracking when the player is destroyed', async ({ page }) => {
        await open(page, { vastTag: LINEAR });
        await play(page);
        await waitForAd(page);
        await destroyAt(page, 2.2);
        await expectNothingLeft(page);

        // Longer than the rest of the ad
        await page.waitForTimeout(4000);
        await expectNothingLeft(page);
        expect(await page.evaluate(() => (window as any).oldVideo.currentSrc)).toMatch(/\/ad_5s\.mp4$/);
        expect(count('impression')).toBe(1);
        expect(count('start')).toBe(1);
        expect(count('thirdQuartile')).toBe(0);
        expect(count('complete')).toBe(0);
        expect(count('skip')).toBe(0);
    });

    test('should remove an overlay and stop its tracking when the player is destroyed', async ({ page }) => {
        await open(page, { vastTag: OVERLAY });
        await play(page);
        await expect(page.locator('.fluid_nonLinear_ad')).toBeVisible();
        await expect.poll(() => count('nonlinear/impression')).toBe(1);
        await destroyAt(page, 0);
        await expectNothingLeft(page);

        // The overlay shows for 6 seconds
        await page.waitForTimeout(7000);
        await expectNothingLeft(page);
        expect(count('nonlinear/impression')).toBe(1);
        expect(count('nonlinear/complete')).toBe(0);
        expect(count('nonlinear/close')).toBe(0);
    });

    test('should remove the creative of a VPAID ad and stop its tracking when the player is destroyed', async ({ page }) => {
        await open(page, { vastTag: VPAID });
        await play(page);
        await expect.poll(() => count('vpaid/start')).toBe(1);
        await destroyAt(page, 0);
        await expectNothingLeft(page);

        // The creative takes 1.5 seconds
        await page.waitForTimeout(3000);
        await expectNothingLeft(page);
        expect(count('vpaid/complete')).toBe(0);
    });

    test('should not request or play a midRoll that was still to come when the player is destroyed', async ({ page }) => {
        // The VAST is requested 5 seconds before the timer, so 3 seconds into the content
        await open(page, { roll: 'midRoll', timer: 8, vastTag: LINEAR });
        await play(page);
        await waitForContent(page);
        await destroyAt(page, 1);

        await page.waitForTimeout(4000);
        await expectNothingLeft(page);
        expect(vastRequests).toEqual([]);
        expect(tracking).toEqual([]);
    });

    test('should play the whole preRoll again in a new player after one was destroyed during its ad', async ({ page }) => {
        await open(page, { vastTag: LINEAR });
        await play(page);
        await waitForAd(page);
        await destroyAt(page, 2.2);
        await expect.poll(() => count('midpoint')).toBe(1);
        tracking = [];
        vastRequests = [];

        await recreate(page);
        await play(page);
        await waitForAd(page);
        await expect(page.locator('.skip_button')).toHaveCount(1);
        await waitForContent(page);

        await expect.poll(() => count('complete')).toBe(1);
        for (const event of ['impression', 'start', 'firstQuartile', 'midpoint', 'thirdQuartile']) {
            expect(count(event), event).toBe(1);
        }
        expect(vastRequests).toEqual([LINEAR]);
        await expect(page.locator('.skip_button')).toHaveCount(0);
        expect(await page.evaluate(() => (window as any).oldVideo.paused)).toBe(true);
    });

    test('should play the midRoll at its own time in a new player after one was destroyed during its ad', async ({ page }) => {
        await open(page, { roll: 'midRoll', timer: 3, vastTag: LINEAR });
        await play(page);
        await waitForAd(page);
        await destroyAt(page, 1);
        tracking = [];

        await recreate(page);
        await page.evaluate(() => {
            const { video } = window as any;
            video.addEventListener('timeupdate', () => {
                if (/content_60s/.test(video.currentSrc) && !(window as any).midRollStarted) {
                    (window as any).contentTime = video.currentTime;
                }
                if (/ad_5s/.test(video.currentSrc)) {
                    (window as any).midRollStarted = true;
                }
            });
        });
        await play(page);
        await waitForContent(page);
        await waitForAd(page);

        const contentTime = await page.evaluate(() => (window as any).contentTime as number);
        expect(contentTime).toBeGreaterThan(2.5);
        expect(contentTime).toBeLessThan(5);
        await expect.poll(() => count('impression')).toBe(1);
        await waitForContent(page);
        await expect.poll(() => count('complete')).toBe(1);
        expect(count('impression')).toBe(1);
    });

    test('should only play the ad of the last player when several were created and destroyed before playing', async ({ page }) => {
        await open(page, { vastTag: LINEAR });
        await page.evaluate(() => {
            for (let i = 0; i < 3; i++) {
                (window as any).instance.destroy();
                (window as any).createPlayer();
            }
        });
        await expect(page.locator('video')).toHaveCount(1);
        await play(page);
        await waitForAd(page);
        await waitForContent(page);

        await expect.poll(() => count('complete')).toBe(1);
        expect(count('impression')).toBe(1);
        expect(count('start')).toBe(1);
        expect(vastRequests).toEqual([LINEAR]);
    });
});
