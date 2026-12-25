import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

/**
 * The methods a page can call on the player instance, like instance.play() and instance.skipTo(),
 * and what they do while an ad plays.
 */
const AD = '/static/e2e/vast_linear_user_tracking.xml'; // 15 seconds, not skippable
const AD_FILE = 'ad_15s.mp4';
const CONTENT_FILE = 'content_60s.mp4';

test.describe('player API', () => {
    let hits: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        hits = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) => {
            hits.push(new URL(route.request().url()).pathname.replace('/tracking/', ''));
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });
    });

    const video = (page: Page) => page.locator('video');
    const playButton = (page: Page) => page.locator('.fluid_controls_container .fluid_button_play');
    const pauseButton = (page: Page) => page.locator('.fluid_controls_container .fluid_button_pause');

    /** Call a method of the player instance */
    const call = (page: Page, method: string, ...args: unknown[]) =>
        page.evaluate(([method, args]) => { (window as any).instance[method as string](...args as unknown[]); }, [method, args] as const);

    const open = async (page: Page, query = '') => {
        await page.goto(`/player_api.html${query}`);
        await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
    };

    /** Wait until the file is playing, past the given time. Returns the playback time */
    const waitForPlaying = async (page: Page, file: string, time = 0) => {
        await expect.poll(() => video(page).evaluate((v: HTMLVideoElement, { file, time }) =>
            v.currentSrc.endsWith(file) && !v.paused && v.currentTime > time, { file, time }), { timeout: 15000 }).toBe(true);
        return getTime(page);
    };

    const getTime = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.currentTime);

    /** Let the ad end soon, without the API. The rest of a 15 second ad doesn't matter here */
    const endAd = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => { v.currentTime = v.duration - 0.5; });

    test('play and pause should control the content, and do nothing when called twice', async ({ page }) => {
        await open(page);

        await call(page, 'play');
        await waitForPlaying(page, CONTENT_FILE, 1.2);
        await call(page, 'play');
        await expect(video(page)).toHaveJSProperty('paused', false);
        await expect(pauseButton(page)).toBeVisible();

        await call(page, 'pause');
        await expect(video(page)).toHaveJSProperty('paused', true);
        await call(page, 'pause');
        await expect(video(page)).toHaveJSProperty('paused', true);

        await call(page, 'play');
        await waitForPlaying(page, CONTENT_FILE);
    });

    test('play should start a preRoll, and play and pause should control and track the ad', async ({ page }) => {
        await open(page, `?vastTag=${AD}`);

        await call(page, 'play');
        await waitForPlaying(page, AD_FILE, 1.5);
        await expect.poll(() => hits).toEqual(['impression', 'start']);

        await call(page, 'pause');
        await call(page, 'pause');
        await expect(video(page)).toHaveJSProperty('paused', true);
        await expect(playButton(page)).toBeVisible();
        await expect.poll(() => hits).toEqual(['impression', 'start', 'pause']);

        const time = await getTime(page);
        await call(page, 'play');
        await call(page, 'play');
        await waitForPlaying(page, AD_FILE, time + 0.5);
        await expect(pauseButton(page)).toBeVisible();
        expect(hits).toEqual(['impression', 'start', 'pause', 'resume']);
    });

    test('play should replay content that has ended', async ({ page }) => {
        await open(page);
        await call(page, 'play');
        await waitForPlaying(page, CONTENT_FILE);
        await call(page, 'skipTo', 59.5);
        await expect(video(page)).toHaveJSProperty('ended', true);

        await call(page, 'play');
        expect(await waitForPlaying(page, CONTENT_FILE)).toBeLessThan(10);
    });

    test('skipTo should move the content, and keep it paused or playing', async ({ page }) => {
        await open(page);

        await call(page, 'skipTo', 20);
        await expect.poll(() => getTime(page)).toBe(20);
        await expect(video(page)).toHaveJSProperty('paused', true);

        await call(page, 'play');
        expect(await waitForPlaying(page, CONTENT_FILE, 20)).toBeLessThan(30);

        await call(page, 'skipTo', 40);
        expect(await waitForPlaying(page, CONTENT_FILE, 40)).toBeLessThan(50);
    });

    test('skipTo should set where the content starts after a preRoll, when called before play', async ({ page }) => {
        await open(page, `?vastTag=${AD}`);
        await call(page, 'skipTo', 20);
        await call(page, 'play');

        // The ad itself starts at its beginning
        expect(await waitForPlaying(page, AD_FILE)).toBeLessThan(10);
        await endAd(page);
        // Known issue FP-531: the content continues up to 2 seconds before the chosen time
        const time = await waitForPlaying(page, CONTENT_FILE);
        expect(time).toBeGreaterThanOrEqual(18);
        expect(time).toBeLessThan(30);
    });

    test('setPlaybackSpeed should change the speed of the content', async ({ page }) => {
        await open(page);
        await call(page, 'setPlaybackSpeed', 1.5);
        await call(page, 'play');
        await waitForPlaying(page, CONTENT_FILE);
        await expect(video(page)).toHaveJSProperty('playbackRate', 1.5);

        await call(page, 'setPlaybackSpeed', 0.5);
        await expect(video(page)).toHaveJSProperty('playbackRate', 0.5);
    });

    test('setPlaybackSpeed should not speed up an ad', async ({ page }) => {
        await open(page, `?vastTag=${AD}`);
        await call(page, 'play');
        await waitForPlaying(page, AD_FILE);

        await call(page, 'setPlaybackSpeed', 2);
        await expect(video(page)).toHaveJSProperty('playbackRate', 1);
    });

    test('setVolume should also apply to the ad, and stay the same for the content after it', async ({ page }) => {
        await open(page, `?roll=midRoll&vastTag=${AD}`);
        await call(page, 'setVolume', 0.5);
        await call(page, 'play');
        await waitForPlaying(page, AD_FILE);
        await expect(video(page)).toHaveJSProperty('volume', 0.5);

        await call(page, 'setVolume', 0.25);
        await expect(video(page)).toHaveJSProperty('volume', 0.25);
        await endAd(page);
        await waitForPlaying(page, CONTENT_FILE);
        await expect(video(page)).toHaveJSProperty('volume', 0.25);
    });

    for (const { name, query, file } of [
        { name: 'content', query: '', file: CONTENT_FILE },
        { name: 'an ad', query: `?vastTag=${AD}`, file: AD_FILE },
    ]) {
        test(`toggleControlBar should keep the control bar visible during ${name}, until it is turned off`, async ({ page }) => {
            const controlBar = page.locator('.fluid_controls_container');
            await open(page, query);
            await call(page, 'play');
            await waitForPlaying(page, file);

            // Move the mouse over the player and out of it, so the control bar hides
            const box = (await video(page).boundingBox())!;
            await page.mouse.move(box.x + 100, box.y + 100);
            await page.mouse.move(box.x + 120, box.y + 120);
            await expect(controlBar).toHaveClass(/fade_in/);
            await page.mouse.move(box.x + box.width + 20, box.y + 100);
            await expect(controlBar).toBeHidden();

            await call(page, 'toggleControlBar', true);
            await expect(controlBar).toBeVisible();
            await expect(controlBar).toHaveCSS('opacity', '1');

            await call(page, 'toggleControlBar', false);
            await expect(controlBar).toBeHidden();
        });
    }

    test('toggleFullScreen should enter and leave fullscreen during an ad, and track it', async ({ page }) => {
        const isFullscreen = () => page.evaluate(() =>
            document.fullscreenElement?.id === 'fluid_video_wrapper_fluid-player-e2e-case');
        await open(page, `?vastTag=${AD}`);
        await call(page, 'play');
        await waitForPlaying(page, AD_FILE, 0.5);
        await expect.poll(() => hits).toEqual(['impression', 'start']);

        await call(page, 'toggleFullScreen');
        await expect.poll(isFullscreen).toBe(true);
        await expect.poll(() => [...hits].sort()).toEqual(['fullscreen', 'impression', 'playerExpand', 'start']);

        await call(page, 'toggleFullScreen');
        await expect.poll(isFullscreen).toBe(false);
        await expect.poll(() => hits).toContain('playerCollapse');

        // The ad plays on
        await waitForVideoToPlay(video(page));
        await expect(video(page)).toHaveJSProperty('duration', 15);
    });
});
