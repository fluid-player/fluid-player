import { test, expect, Locator, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * Double clicking the video with a mouse opens or leaves fullscreen (layoutControls.doubleclickFullscreen, on by default).
 * The browser also sends the two single clicks: these pause and resume, so playback ends up as it was.
 *
 * On a linear ad, a click opens the landing page instead. IAB VAST 4.0, "Tracking" section (~p.19): <ClickTracking>
 * is requested when the viewer clicks the ad.
 */
const WRAPPER_ID = 'fluid_video_wrapper_fluid-player-e2e-case';
const CLICK_THROUGH = 'http://www.example.com/clickthrough';
const CLICK_TRACKING = ['http://www.example.com/click-tracking-1', 'http://www.example.com/click-tracking-2'];

test.describe('double click', () => {
    let requests: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        requests = [];

        // Answer all tracking and landing pages here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) => {
            requests.push(route.request().url());
            return route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' });
        });
    });

    const video = (page: Page) => page.locator('video');
    const isPaused = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.paused);
    const currentSrc = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.currentSrc);
    const fullscreenElement = (page: Page) => page.evaluate(() => document.fullscreenElement?.id ?? null);

    /** Opens the page and presses the big play button */
    const start = async (page: Page, options: { doubleclickFullscreen?: boolean; ad?: object } = {}) => {
        const params = new URLSearchParams();
        if (options.doubleclickFullscreen !== undefined) {
            params.set('doubleclickFullscreen', String(options.doubleclickFullscreen));
        }
        if (options.ad) {
            params.set('ads', JSON.stringify([{ roll: 'preRoll', ...options.ad }]));
        }

        await page.goto(`/double_click.html?${params}`);
        await page.locator('.fluid_initial_play').click();
    };

    const waitUntilPlaying = async (page: Page, file: string) => {
        await expect.poll(() => currentSrc(page), { timeout: 15000 }).toContain(file);
        await waitForVideoToPlay(video(page));
        await expect.poll(() => getVideoCurrentTime(video(page)), { timeout: 15000 }).toBeGreaterThan(0.3);
    };

    /** Double click like a viewer does: with a short pause between the clicks, and away from the icon in the center */
    const doubleClick = async (page: Page, target: Locator, position = { x: 150, y: 150 }) => {
        const { x, y } = (await target.boundingBox())!;
        await page.mouse.move(x + position.x, y + position.y);
        await page.mouse.down({ clickCount: 1 });
        await page.mouse.up({ clickCount: 1 });
        await page.waitForTimeout(100);
        await page.mouse.down({ clickCount: 2 });
        await page.mouse.up({ clickCount: 2 });
    };

    const expectToKeepPlaying = async (page: Page) => {
        await expect.poll(() => isPaused(page)).toBe(false);
        const time = await getVideoCurrentTime(video(page));
        await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(time + 0.5);
        expect(await isPaused(page)).toBe(false);
    };

    test('should open and leave fullscreen while the video keeps playing', async ({ page }) => {
        const fullscreenButton = page.locator('.fluid_control_fullscreen');
        await start(page);
        await waitUntilPlaying(page, 'content_60s.mp4');

        await doubleClick(page, video(page));
        await expect.poll(() => fullscreenElement(page)).toBe(WRAPPER_ID);
        await expect(fullscreenButton).toHaveClass(/fluid_button_fullscreen_exit/);
        await expectToKeepPlaying(page);

        await doubleClick(page, video(page));
        await expect.poll(() => fullscreenElement(page)).toBeNull();
        await expect(fullscreenButton).not.toHaveClass(/fluid_button_fullscreen_exit/);
        await expectToKeepPlaying(page);
    });

    test('should keep a paused video paused', async ({ page }) => {
        await start(page);
        await waitUntilPlaying(page, 'content_60s.mp4');
        await page.locator('.fluid_control_playpause').click();
        await expect.poll(() => isPaused(page)).toBe(true);

        await doubleClick(page, video(page));
        await expect.poll(() => fullscreenElement(page)).toBe(WRAPPER_ID);
        await expect.poll(() => isPaused(page)).toBe(true);
        await page.waitForTimeout(500);
        expect(await isPaused(page)).toBe(true);
    });

    test('doubleclickFullscreen: false should not open fullscreen, and keep playing', async ({ page }) => {
        await start(page, { doubleclickFullscreen: false });
        await waitUntilPlaying(page, 'content_60s.mp4');

        await doubleClick(page, video(page));
        await expectToKeepPlaying(page);
        expect(await fullscreenElement(page)).toBeNull();
    });

    test('should not open fullscreen when double clicking a button in the control bar', async ({ page }) => {
        await start(page);
        await waitUntilPlaying(page, 'content_60s.mp4');
        await page.evaluate(() => {
            (window as any).muteChanges = [];
            const player = document.querySelector('video') as HTMLVideoElement;
            player.addEventListener('volumechange', () => (window as any).muteChanges.push(player.muted));
        });

        await doubleClick(page, page.locator('.fluid_control_mute'), { x: 10, y: 10 });
        // Both clicks reached the button: muted and unmuted again
        await expect.poll(() => page.evaluate(() => (window as any).muteChanges.length)).toBeGreaterThanOrEqual(2);
        expect(await video(page).evaluate((v: HTMLVideoElement) => v.muted)).toBe(false);
        await expectToKeepPlaying(page);
        expect(await fullscreenElement(page)).toBeNull();
    });

    test('should open the landing page of a linear ad once, track one click, and resume the ad', async ({ page }) => {
        await start(page, { ad: { vastTag: '/static/vast_click_cta_e2e.xml' } });
        await waitUntilPlaying(page, 'ad_5s.mp4');

        const popups: Page[] = [];
        page.on('popup', (popup) => popups.push(popup));

        await doubleClick(page, page.locator('.vast_clickthrough_layer'));
        await expect.poll(() => popups.length).toBe(1);
        await expect(popups[0]).toHaveURL(CLICK_THROUGH);
        await expectToKeepPlaying(page);

        expect(await currentSrc(page)).toContain('ad_5s.mp4');
        expect(popups).toHaveLength(1);
        expect(requests.filter((url) => url.includes('click-tracking')).sort()).toEqual(CLICK_TRACKING);
        expect(await fullscreenElement(page)).toBeNull();
    });

    test('should open fullscreen during a linear ad that is not clickable', async ({ page }) => {
        await start(page, { ad: { vastTag: '/static/vast_click_cta_e2e.xml', adClickable: false } });
        await waitUntilPlaying(page, 'ad_5s.mp4');

        let popups = 0;
        page.on('popup', () => popups++);

        await doubleClick(page, video(page));
        await expect.poll(() => fullscreenElement(page)).toBe(WRAPPER_ID);
        await expectToKeepPlaying(page);

        expect(await currentSrc(page)).toContain('ad_5s.mp4');
        expect(popups).toBe(0);
        expect(requests.filter((url) => url.includes('click'))).toEqual([]);
    });

    test('should open fullscreen next to an overlay ad, and keep the overlay', async ({ page }) => {
        const overlay = page.locator('.fluid_nonLinear_ad img');
        await start(page, { ad: { vastTag: '/static/vast_nonlinear_e2e.xml' } });
        await waitUntilPlaying(page, 'content_60s.mp4');
        await expect(overlay).toBeVisible();

        await doubleClick(page, video(page));
        await expect.poll(() => fullscreenElement(page)).toBe(WRAPPER_ID);
        await expectToKeepPlaying(page);

        await expect(overlay).toBeVisible();
        expect(requests.filter((url) => url.includes('landing') || url.includes('clickTracking'))).toEqual([]);
    });
});
