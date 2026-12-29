import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

/**
 * autoRotateFullScreen: a player in view opens in fullscreen when the phone or tablet is rotated to landscape.
 * It only works on iOS on purpose (FP-188), because browsers on Android did not allow it reliably.
 *
 * The device is simulated with its user agent, touch support and viewport. A rotation only changes the orientation that the
 * page sees, not the size of the viewport, because Firefox closes fullscreen when that changes.
 */
const VIEWPORT = { width: 390, height: 664 };
const PORTRAIT = 'portrait';
const LANDSCAPE = 'landscape';

const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const wrapper = (page: Page) => page.locator('#fluid_video_wrapper_fluid-player-e2e-case');
const video = (page: Page) => page.locator('video');
const enterButton = (page: Page) => page.locator('.fluid_control_fullscreen.fluid_button_fullscreen');
const exitButton = (page: Page) => page.locator('.fluid_control_fullscreen.fluid_button_fullscreen_exit');

const fullscreenId = (page: Page) => page.evaluate(() => document.fullscreenElement ? document.fullscreenElement.id : null);
const PLAYER_ID = 'fluid_video_wrapper_fluid-player-e2e-case';

/** Whether the player has noticed that it is in (or out of) view, which decides if it reacts to a rotation */
const waitForInView = (page: Page, inView: boolean) => expect(video(page)).toHaveJSProperty('inView', inView);

async function open(page: Page, layout: object = { autoRotateFullScreen: true }, params: Record<string, string> = {}): Promise<void> {
    await page.goto(`/auto_rotate_fullscreen.html?${new URLSearchParams({ layout: JSON.stringify(layout), ...params })}`);
}

const rotate = (page: Page, orientation: typeof PORTRAIT | typeof LANDSCAPE) =>
    page.evaluate((landscape) => (window as any).rotateDevice(landscape), orientation === LANDSCAPE);

/** Tap to start the video. Browsers only allow fullscreen shortly after a tap, so rotate soon after this */
async function start(page: Page): Promise<void> {
    await wrapper(page).tap();
    await waitForVideoToPlay(video(page));
}

/** Gives the player the time to react to a rotation, for the tests that expect no reaction */
const settle = (page: Page) => page.waitForTimeout(500);

test.describe('fullscreen when rotating the device', () => {
    test.use({ viewport: VIEWPORT, hasTouch: true });

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);

        await page.addInitScript(() => {
            const landscape = Object.assign(new EventTarget(), { matches: false });
            const matchMedia = window.matchMedia.bind(window);
            window.matchMedia = (query) =>
                query === '(orientation: landscape)' ? landscape as MediaQueryList : matchMedia(query);
            (window as any).rotateDevice = (matches: boolean) => {
                landscape.matches = matches;
                landscape.dispatchEvent(new Event('change'));
            };
        });
    });

    test.describe('iPad', () => {
        test.use({ userAgent: IPAD });

        test('should open fullscreen in landscape and close it in portrait, and keep the video playing', async ({ page }) => {
            await open(page);
            await waitForInView(page, true);
            await start(page);
            await expect(enterButton(page)).toHaveCount(1);

            await rotate(page, LANDSCAPE);
            await expect.poll(() => fullscreenId(page)).toBe(PLAYER_ID);
            await expect(exitButton(page)).toHaveCount(1);
            await expect(video(page)).toHaveJSProperty('paused', false);

            await rotate(page, PORTRAIT);
            await expect.poll(() => fullscreenId(page)).toBeNull();
            await expect(enterButton(page)).toHaveCount(1);
            await expect(video(page)).toHaveJSProperty('paused', false);
        });

        test('should open fullscreen again on the next rotation', async ({ page }) => {
            await open(page);
            await waitForInView(page, true);
            await start(page);

            for (let i = 0; i < 2; i++) {
                await rotate(page, LANDSCAPE);
                await expect.poll(() => fullscreenId(page)).toBe(PLAYER_ID);
                await rotate(page, PORTRAIT);
                await expect.poll(() => fullscreenId(page)).toBeNull();
            }
        });

        test('should stay in fullscreen when it was opened with the button before rotating', async ({ page }) => {
            await open(page);
            await waitForInView(page, true);
            await start(page);

            await enterButton(page).tap();
            await expect.poll(() => fullscreenId(page)).toBe(PLAYER_ID);

            await rotate(page, LANDSCAPE);
            await settle(page);
            expect(await fullscreenId(page)).toBe(PLAYER_ID);
            await expect(exitButton(page)).toHaveCount(1);
        });

        test('should close fullscreen with the button after rotating', async ({ page }) => {
            await open(page);
            await waitForInView(page, true);
            await start(page);
            await rotate(page, LANDSCAPE);
            await expect.poll(() => fullscreenId(page)).toBe(PLAYER_ID);

            await exitButton(page).tap();
            await expect.poll(() => fullscreenId(page)).toBeNull();
            await expect(enterButton(page)).toHaveCount(1);
        });

        test('should not react when the player is scrolled out of view, until it is back in view', async ({ page }) => {
            await open(page);
            await waitForInView(page, true);
            await start(page);

            await page.evaluate(() => window.scrollTo(0, 2000));
            await waitForInView(page, false);
            await rotate(page, LANDSCAPE);
            await settle(page);
            expect(await fullscreenId(page)).toBeNull();
            await expect(enterButton(page)).toHaveCount(1);

            await rotate(page, PORTRAIT);
            await page.evaluate(() => window.scrollTo(0, 0));
            await waitForInView(page, true);
            // Any tap allows fullscreen again
            await wrapper(page).tap();
            await rotate(page, LANDSCAPE);
            await expect.poll(() => fullscreenId(page)).toBe(PLAYER_ID);
        });

        test('should open fullscreen during a linear ad, and keep the ad playing', async ({ page }) => {
            await open(page, { autoRotateFullScreen: true }, { vastTag: '/static/e2e/vast_linear_user_tracking.xml' });
            await waitForInView(page, true);
            await start(page);
            await expect(video(page)).toHaveJSProperty('duration', 15);
            await waitForVideoToPlay(video(page));

            await rotate(page, LANDSCAPE);
            await expect.poll(() => fullscreenId(page)).toBe(PLAYER_ID);
            await expect(video(page)).toHaveJSProperty('paused', false);
            await expect(video(page)).toHaveJSProperty('duration', 15);

            await rotate(page, PORTRAIT);
            await expect.poll(() => fullscreenId(page)).toBeNull();
            await expect(video(page)).toHaveJSProperty('paused', false);
        });

        for (const [name, layout] of [['by default', {}], ['with autoRotateFullScreen: false', { autoRotateFullScreen: false }]] as const) {
            test(`should not react ${name}`, async ({ page }) => {
                await open(page, layout);
                await waitForInView(page, true);
                await start(page);

                await rotate(page, LANDSCAPE);
                await settle(page);
                expect(await fullscreenId(page)).toBeNull();
                await expect(enterButton(page)).toHaveCount(1);
            });
        }
    });

    test.describe('iPhone', () => {
        test.use({ userAgent: IPHONE });

        test.beforeEach(async ({ page }) => {
            // An iPhone can only show the video itself in fullscreen, with its own controls. Simulate those functions
            await page.addInitScript(() => {
                for (const name of ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen', 'mozRequestFullScreen']) {
                    delete (Element.prototype as any)[name];
                    delete (HTMLElement.prototype as any)[name];
                }

                const calls: string[] = (window as any).fullscreenCalls = [];
                Object.assign(HTMLVideoElement.prototype, {
                    webkitSupportsFullscreen: true,
                    webkitEnterFullscreen(this: HTMLVideoElement) {
                        calls.push(this.id);
                    },
                });
            });
        });

        test('should open the video in the fullscreen mode of the iPhone', async ({ page }) => {
            await open(page);
            await waitForInView(page, true);
            await start(page);

            await rotate(page, LANDSCAPE);
            await expect.poll(() => page.evaluate(() => (window as any).fullscreenCalls)).toEqual(['fluid-player-e2e-case']);
            await expect(exitButton(page)).toHaveCount(1);
        });

        test('should not react when the player is scrolled out of view', async ({ page }) => {
            await open(page);
            await waitForInView(page, true);
            await page.evaluate(() => window.scrollTo(0, 2000));
            await waitForInView(page, false);

            await rotate(page, LANDSCAPE);
            await settle(page);
            expect(await page.evaluate(() => (window as any).fullscreenCalls)).toEqual([]);
        });
    });

    test('should not react on a touch device that does not run iOS', async ({ page }) => {
        await open(page);
        await start(page);

        await rotate(page, LANDSCAPE);
        await settle(page);
        expect(await fullscreenId(page)).toBeNull();
        await expect(enterButton(page)).toHaveCount(1);
    });
});
