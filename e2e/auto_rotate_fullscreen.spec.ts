import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

/**
 * autoRotateFullScreen: a player in view opens in fullscreen when the phone or tablet is rotated to landscape (FP-571).
 * - Android puts the whole player in fullscreen
 * - iPhone and iPad put the video in the fullscreen player of Apple, or fill the page with CSS when Safari refuses that
 *
 * The device is simulated with its user agent, touch support and viewport. A rotation only changes the orientation that the
 * page sees, not the size of the viewport, because Firefox closes fullscreen when that changes.
 */
const VIEWPORT = { width: 390, height: 664 };
const PORTRAIT = 'portrait';
const LANDSCAPE = 'landscape';

const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
/** What an iPad sends by default */
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36';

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

/** Whether the fullscreen player of Apple is open */
const isApplePlayerOpen = (page: Page) => page.evaluate(() => (document.querySelector('video') as any).webkitDisplayingFullscreen);

const setMaxTouchPoints = (page: Page, points: number) => page.addInitScript((maxTouchPoints) => {
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => maxTouchPoints });
}, points);

test.describe('fullscreen when rotating the device', () => {
    test.use({ viewport: VIEWPORT, hasTouch: true });

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);

        await page.addInitScript(() => {
            const query = Object.assign(new EventTarget(), { matches: false });
            const orientation = Object.assign(new EventTarget(), { type: 'portrait-primary' });
            const matchMedia = window.matchMedia.bind(window);
            window.matchMedia = (media) =>
                media === '(orientation: landscape)' ? query as MediaQueryList : matchMedia(media);
            Object.defineProperty(screen, 'orientation', { get: () => orientation });
            (window as any).rotateDevice = (isLandscape: boolean) => {
                query.matches = isLandscape;
                orientation.type = isLandscape ? 'landscape-primary' : 'portrait-primary';
                query.dispatchEvent(new Event('change'));
                orientation.dispatchEvent(new Event('change'));
            };
        });
    });

    test.describe('iPhone and iPad', () => {
        test.beforeEach(async ({ page }) => {
            await setMaxTouchPoints(page, 5);
            // Firefox does not have the fullscreen player of Apple. Simulate it, and let a test refuse it like Safari can
            await page.addInitScript(() => {
                Object.assign(HTMLVideoElement.prototype, {
                    webkitDisplayingFullscreen: false,
                    webkitEnterFullscreen(this: any) {
                        if ((window as any).refuseFullscreen) {
                            throw new DOMException('', 'InvalidStateError');
                        }
                        this.webkitDisplayingFullscreen = true;
                    },
                    webkitExitFullscreen(this: any) {
                        this.webkitDisplayingFullscreen = false;
                    },
                });
            });
        });

        for (const [name, userAgent] of [['iPhone', IPHONE], ['iPad', IPAD], ['iPad that identifies as a Mac', MAC]]) {
            test.describe(name, () => {
                test.use({ userAgent });

                test('should open and close fullscreen on every rotation, and keep the video playing', async ({ page }) => {
                    await open(page);
                    await waitForInView(page, true);
                    await start(page);

                    for (let i = 0; i < 2; i++) {
                        await rotate(page, LANDSCAPE);
                        expect(await isApplePlayerOpen(page)).toBe(true);
                        await rotate(page, PORTRAIT);
                        expect(await isApplePlayerOpen(page)).toBe(false);
                    }
                    await expect(video(page)).toHaveJSProperty('paused', false);
                });
            });
        }

        test.describe('all', () => {
            test.use({ userAgent: IPHONE });

            test('should fill the page when Safari refuses fullscreen, until it is rotated back', async ({ page }) => {
                await open(page);
                await waitForInView(page, true);
                await start(page);
                await page.evaluate(() => { (window as any).refuseFullscreen = true; });

                await rotate(page, LANDSCAPE);
                expect(await wrapper(page).boundingBox()).toEqual({ x: 0, y: 0, ...VIEWPORT });
                await expect(exitButton(page)).toHaveCount(1);

                await rotate(page, PORTRAIT);
                expect((await wrapper(page).boundingBox())!.width).toBe(320);
                await expect(enterButton(page)).toHaveCount(1);
                await expect(video(page)).toHaveJSProperty('paused', false);
            });

            test('should stop filling the page with the fullscreen button', async ({ page }) => {
                await open(page);
                await waitForInView(page, true);
                await start(page);
                await page.evaluate(() => { (window as any).refuseFullscreen = true; });
                await rotate(page, LANDSCAPE);

                await exitButton(page).tap();
                await expect(enterButton(page)).toHaveCount(1);
                expect((await wrapper(page).boundingBox())!.width).toBe(320);
                expect(await fullscreenId(page)).toBeNull();
            });

            test('should not react before the video has started', async ({ page }) => {
                await open(page);
                await waitForInView(page, true);

                await rotate(page, LANDSCAPE);
                await settle(page);
                expect(await isApplePlayerOpen(page)).toBe(false);
                await expect(enterButton(page)).toHaveCount(1);
            });

            test('should not react when the player is scrolled out of view', async ({ page }) => {
                await open(page);
                await waitForInView(page, true);
                await start(page);
                await page.evaluate(() => window.scrollTo(0, 2000));
                await waitForInView(page, false);

                await rotate(page, LANDSCAPE);
                await settle(page);
                expect(await isApplePlayerOpen(page)).toBe(false);
            });

            for (const [name, layout] of [['by default', {}], ['with autoRotateFullScreen: false', { autoRotateFullScreen: false }]] as const) {
                test(`should not react ${name}`, async ({ page }) => {
                    await open(page, layout);
                    await start(page);

                    await rotate(page, LANDSCAPE);
                    await settle(page);
                    expect(await isApplePlayerOpen(page)).toBe(false);
                    await expect(enterButton(page)).toHaveCount(1);
                });
            }
        });
    });

    test.describe('Android', () => {
        test.use({ userAgent: ANDROID });

        test('should open and close fullscreen on every rotation, and keep the video playing', async ({ page }) => {
            await open(page);
            await waitForInView(page, true);
            await start(page);

            for (let i = 0; i < 2; i++) {
                await rotate(page, LANDSCAPE);
                await expect.poll(() => fullscreenId(page)).toBe(PLAYER_ID);
                await expect(exitButton(page)).toHaveCount(1);
                await rotate(page, PORTRAIT);
                await expect.poll(() => fullscreenId(page)).toBeNull();
                await expect(enterButton(page)).toHaveCount(1);
            }
            await expect(video(page)).toHaveJSProperty('paused', false);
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

        test('should open fullscreen during a linear ad, and keep the ad playing', async ({ page }) => {
            await open(page, { autoRotateFullScreen: true }, { vastTag: '/static/e2e/vast_linear_user_tracking.xml' });
            await waitForInView(page, true);
            await start(page);
            await expect(video(page)).toHaveJSProperty('duration', 15);
            await waitForVideoToPlay(video(page));

            await rotate(page, LANDSCAPE);
            await expect.poll(() => fullscreenId(page)).toBe(PLAYER_ID);
            await rotate(page, PORTRAIT);
            await expect.poll(() => fullscreenId(page)).toBeNull();
            await expect(video(page)).toHaveJSProperty('paused', false);
            await expect(video(page)).toHaveJSProperty('duration', 15);
        });
    });

    test('should not react on a Mac', async ({ page }) => {
        await setMaxTouchPoints(page, 0);
        await page.addInitScript((userAgent) => {
            Object.defineProperty(navigator, 'userAgent', { get: () => userAgent });
        }, MAC);
        await open(page);
        await start(page);

        await rotate(page, LANDSCAPE);
        await settle(page);
        expect(await fullscreenId(page)).toBeNull();
        await expect(enterButton(page)).toHaveCount(1);
    });
});
