import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { setVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * layoutControls.autoPlay and layoutControls.loop on a player with ads.
 * Both only apply to the content: an ad starts by itself with autoPlay, but it must never loop.
 */
const LINEAR = '/static/vast_linear_e2e.xml'; // Ad of 5 seconds, can be skipped after 2
const OVERLAY = '/static/vast_nonlinear_e2e.xml';
const NO_AD = '/static/vast_no_ad.xml';
const TRACKING_BASE = 'http://www.example.com/';

test.describe('autoplay and loop with ads', () => {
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

    const open = (page: Page, controls: object, ads: object[] = []) =>
        page.goto(`/ads_autoplay_loop.html?controls=${encodeURIComponent(JSON.stringify(controls))}` +
            `&ads=${encodeURIComponent(JSON.stringify(ads))}`);

    const play = (page: Page) => page.locator('.fluid_controls_container .fluid_button_play').click();

    const currentTime = (page: Page) =>
        page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime);

    const waitForFile = async (page: Page, file: RegExp) => {
        await expect.poll(
            () => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentSrc),
            { timeout: 15000 }
        ).toMatch(file);
        await waitForVideoToPlay(page.locator('video'));
    };

    const waitForAd = (page: Page) => waitForFile(page, /\/ad_5s\.mp4$/);
    const waitForContent = (page: Page) => waitForFile(page, /\/content_60s\.mp4$/);

    /** Seek to the end of the content and wait until it plays again from the start, past the given time */
    const expectContentToLoop = async (page: Page, playUntil: number) => {
        await setVideoCurrentTime(page.locator('video'), 58);
        await expect.poll(() => currentTime(page)).toBeGreaterThanOrEqual(58);
        await expect.poll(() => currentTime(page), { timeout: 10000 }).toBeLessThan(10);
        await expect.poll(() => currentTime(page), { timeout: 10000 }).toBeGreaterThan(playUntil);
        await expect(page.locator('video')).toHaveJSProperty('paused', false);
        expect(await currentTime(page)).toBeLessThan(20);
        expect(await page.locator('video').evaluate((video: HTMLVideoElement) => video.currentSrc))
            .toMatch(/\/content_60s\.mp4$/);
    };

    test.describe('autoPlay', () => {
        // Browsers only allow autoplay without sound, unless they are configured differently
        const AUTOPLAY = { autoPlay: true, mute: true };

        test('should start the preRoll and then the content without a click', async ({ page }) => {
            await open(page, AUTOPLAY, [{ roll: 'preRoll', vastTag: LINEAR }]);
            await waitForAd(page);
            await expect(page.locator('.skip_button')).toBeVisible();
            await waitForContent(page);

            await expect.poll(() => count('complete')).toBe(1);
            expect(count('impression')).toBe(1);
            expect(count('start')).toBe(1);
            expect(vastRequests).toEqual([LINEAR]);
            await expect(page.locator('.skip_button')).toHaveCount(0);
        });

        test('should keep both the ad and the content silent with mute', async ({ page }) => {
            await open(page, AUTOPLAY, [{ roll: 'preRoll', vastTag: LINEAR }]);
            const isSilent = () => page.locator('video')
                .evaluate((video: HTMLVideoElement) => video.muted || video.volume === 0);

            await waitForAd(page);
            expect(await isSilent()).toBe(true);
            await waitForContent(page);
            expect(await isSilent()).toBe(true);
        });

        test('should start the content with an overlay preRoll on top', async ({ page }) => {
            await open(page, AUTOPLAY, [{ roll: 'preRoll', vastTag: OVERLAY }]);
            await expect(page.locator('.fluid_nonLinear_ad')).toBeVisible();
            await waitForContent(page);
            await expect.poll(() => count('nonlinear/impression')).toBe(1);
        });

        test('should start the content when the preRoll has no ad', async ({ page }) => {
            await open(page, AUTOPLAY, [{ roll: 'preRoll', vastTag: NO_AD }]);
            await expect.poll(() => vastRequests).toEqual([NO_AD]);
            await waitForContent(page);
            await expect.poll(() => currentTime(page)).toBeGreaterThan(1);
            expect(tracking).toEqual([]);
        });

        test('should wait for a click, without requesting the ad, when the browser blocks autoplay', async ({ page }) => {
            // Whether a browser blocks autoplay depends on its settings, so do here what it does when it blocks
            await page.addInitScript(() => {
                const originalPlay = HTMLMediaElement.prototype.play;
                let clicked = false;
                document.addEventListener('click', () => { clicked = true; }, true);
                HTMLMediaElement.prototype.play = function () {
                    if (clicked) {
                        return originalPlay.call(this);
                    }
                    (window as any).blockedPlays = ((window as any).blockedPlays || 0) + 1;
                    return Promise.reject(new DOMException('Autoplay is blocked', 'NotAllowedError'));
                };
            });
            await open(page, { autoPlay: true }, [{ roll: 'preRoll', vastTag: LINEAR }]);
            await expect.poll(() => page.evaluate(() => (window as any).blockedPlays)).toBe(1);
            await page.waitForTimeout(1500);
            await expect(page.locator('video')).toHaveJSProperty('paused', true);
            expect(vastRequests).toEqual([]);
            expect(tracking).toEqual([]);

            await page.locator('.fluid_initial_play_button_container').click();
            await waitForAd(page);
            await waitForContent(page);
            await expect.poll(() => count('complete')).toBe(1);
            expect(count('impression')).toBe(1);
            expect(vastRequests).toEqual([LINEAR]);
        });
    });

    test.describe('loop', () => {
        test('should play the preRoll once and only loop the content', async ({ page }) => {
            await open(page, { loop: true }, [{ roll: 'preRoll', vastTag: LINEAR }]);
            await play(page);
            await waitForAd(page);
            await expect(page.locator('video')).toHaveJSProperty('loop', false);
            await waitForContent(page);
            await expectContentToLoop(page, 2);

            expect(count('impression')).toBe(1);
            expect(count('complete')).toBe(1);
            expect(vastRequests).toEqual([LINEAR]);
        });

        test('should still loop the content after the preRoll is skipped', async ({ page }) => {
            await open(page, { loop: true }, [{ roll: 'preRoll', vastTag: LINEAR }]);
            await play(page);
            await skipAd(page);
            await waitForContent(page);
            await expectContentToLoop(page, 1);

            expect(count('skip')).toBe(1);
            expect(count('complete')).toBe(0);
        });

        test('should play a midRoll once and not again when the content loops', async ({ page }) => {
            await open(page, { loop: true }, [{ roll: 'midRoll', timer: 3, vastTag: LINEAR }]);
            await play(page);
            await waitForAd(page);
            await expect(page.locator('video')).toHaveJSProperty('loop', false);
            await waitForContent(page);

            // Past the timer of the midRoll
            await expectContentToLoop(page, 5);
            expect(count('impression')).toBe(1);
            expect(count('complete')).toBe(1);
            expect(vastRequests).toEqual([LINEAR]);
        });

        test('should stop at the end of the content after a preRoll when loop is off', async ({ page }) => {
            await open(page, {}, [{ roll: 'preRoll', vastTag: LINEAR }]);
            await play(page);
            await skipAd(page);
            await waitForContent(page);
            await setVideoCurrentTime(page.locator('video'), 58);

            await expect(page.locator('video')).toHaveJSProperty('ended', true, { timeout: 10000 });
            await page.waitForTimeout(1000);
            await expect(page.locator('video')).toHaveJSProperty('ended', true);
        });
    });
});
