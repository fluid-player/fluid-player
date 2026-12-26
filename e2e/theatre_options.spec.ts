import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';

/**
 * Theatre mode: theatreSettings, theatreAdvanced, switching to and from the other display modes, and ad tracking.
 * The basic toggle is covered in fullscreen_theatre.spec.ts.
 */
// VAST 4.0 spec reference: IAB VAST 4.0, "Tracking" section (~p.19).
// playerExpand and playerCollapse report that the viewer made the player bigger or smaller during an ad.
const TRACKING_BASE = 'http://www.example.com/tracking/';
const TRACKED_AD = '/static/e2e/vast_linear_user_tracking.xml';
const SKIPPABLE_AD = '/static/vast_linear_skip_skippable.xml';

const VIEWPORT = { width: 1280, height: 720 };
const NORMAL_BOX = { x: 0, y: 0, width: 640, height: 360 };
const SIDE_MARGIN = 10;

// The player uses the size of the screen to center a width in pixels, so it has to match the window
test.use({ viewport: VIEWPORT, screen: VIEWPORT });

const player = (page: Page) => page.locator('#fluid_video_wrapper_fluid-player-e2e-case');

const open = (page: Page, layout: object = {}, vastTag = '') =>
    page.goto(`/theatre_options.html?layout=${encodeURIComponent(JSON.stringify(layout))}&vastTag=${encodeURIComponent(vastTag)}`);

/** The control bar can be hidden after a change of display mode, until the mouse moves over the player */
const clickControl = async (page: Page, name: 'theatre' | 'fullscreen' | 'mini_player') => {
    const box = (await player(page).boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 100);
    await page.mouse.move(box.x + 120, box.y + 110);
    await page.locator(`.fluid_control_${name}`).click();
};

const expectBox = (page: Page, expected: { x: number; y: number; width: number; height: number }) =>
    expect.poll(async () => {
        const { x, y, width, height } = (await player(page).boundingBox())!;
        return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    }).toEqual(expected);

const isFullscreen = (page: Page) => page.evaluate(() => !!document.fullscreenElement);

const theatreEvents = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).theatreEvents);

test.describe('theatre mode options', () => {
    let pageErrors: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
    });

    test.afterEach(() => {
        expect(pageErrors).toEqual([]);
    });

    test.describe('theatreSettings', () => {
        test('should use the full width and 60% of the height by default', async ({ page }) => {
            await open(page);
            await expectBox(page, NORMAL_BOX);

            await clickControl(page, 'theatre');
            await expectBox(page, { x: 0, y: 0, width: 1280, height: 432 });

            await clickControl(page, 'theatre');
            await expectBox(page, NORMAL_BOX);
        });

        for (const { width, pixels } of [{ width: '80%', pixels: 1024 }, { width: '800px', pixels: 800 }]) {
            for (const { horizontalAlign, x } of [
                { horizontalAlign: 'left', x: SIDE_MARGIN },
                { horizontalAlign: 'center', x: (VIEWPORT.width - pixels) / 2 },
                { horizontalAlign: 'right', x: VIEWPORT.width - pixels - SIDE_MARGIN },
            ]) {
                test(`should align a player of ${width} to the ${horizontalAlign}, below marginTop`, async ({ page }) => {
                    await open(page, { theatreSettings: { width, height: '400px', marginTop: 30, horizontalAlign } });

                    await clickControl(page, 'theatre');
                    await expectBox(page, { x, y: 30, width: pixels, height: 400 });

                    // Nothing of the theatre position is left behind
                    await clickControl(page, 'theatre');
                    await expectBox(page, NORMAL_BOX);
                });
            }
        }

        test('should fill the container again after theatre mode with fillToContainer', async ({ page }) => {
            await open(page, { fillToContainer: true });

            await clickControl(page, 'theatre');
            await expectBox(page, { x: 0, y: 0, width: 1280, height: 432 });
            await clickControl(page, 'theatre');
            await expectBox(page, NORMAL_BOX);

            await page.locator('#page-container').evaluate((container) => {
                container.style.width = '500px';
                container.style.height = '300px';
            });
            await expectBox(page, { x: 0, y: 0, width: 500, height: 300 });
        });
    });

    test('should leave theatre mode with a click on the page, not with a click on the player', async ({ page }) => {
        await open(page, { theatreSettings: { width: '50%', height: '300px' } });

        await clickControl(page, 'theatre');
        await page.locator('video').click({ position: { x: 100, y: 100 } });
        await expect(player(page)).toHaveClass(/fluid_theatre_mode/);

        await page.mouse.click(1200, 650);
        await expect(player(page)).not.toHaveClass(/fluid_theatre_mode/);
        await expectBox(page, NORMAL_BOX);
        expect(await theatreEvents(page)).toEqual(['theatreModeOn', 'theatreModeOff']);
    });

    test.describe('theatre button', () => {
        test('should be hidden with allowTheatre: false', async ({ page }) => {
            await open(page, { allowTheatre: false });
            await expect(page.locator('.fluid_control_fullscreen')).toBeVisible();
            await expect(page.locator('.fluid_control_theatre')).toBeHidden();
        });

        test('should be hidden when the player is in an iframe', async ({ page }) => {
            await open(page);
            await expect(page.locator('.fluid_control_theatre')).toBeVisible();

            await page.evaluate(() => {
                document.body.innerHTML = '<iframe src="/theatre_options.html" width="800" height="500"></iframe>';
            });
            const frame = page.frameLocator('iframe');
            await expect(frame.locator('.fluid_control_fullscreen')).toBeVisible();
            await expect(frame.locator('.fluid_control_theatre')).toBeHidden();
        });
    });

    test.describe('theatreAdvanced', () => {
        const theatreAdvanced = { theatreElement: 'fluid-player-e2e-case', classToApply: 'custom-theatre' };
        const customElement = (page: Page) => page.locator('.custom-theatre');

        test('should only toggle the class, and stay on after a click on the page', async ({ page }) => {
            await open(page, { theatreAdvanced });

            await clickControl(page, 'theatre');
            await expect(customElement(page)).toHaveId('fluid-player-e2e-case');
            await expect(player(page)).not.toHaveClass(/fluid_theatre_mode/);
            await expectBox(page, NORMAL_BOX);

            await page.mouse.click(1200, 650);
            await expect(customElement(page)).toHaveCount(1);
            expect(await theatreEvents(page)).toEqual(['theatreModeOn']);

            await clickControl(page, 'theatre');
            await expect(customElement(page)).toHaveCount(0);
            expect(await theatreEvents(page)).toEqual(['theatreModeOn', 'theatreModeOff']);
        });

        test('should remove the class when going to fullscreen', async ({ page }) => {
            await open(page, { theatreAdvanced });

            await clickControl(page, 'theatre');
            await expect(customElement(page)).toHaveCount(1);
            await clickControl(page, 'fullscreen');
            await expect.poll(() => isFullscreen(page)).toBe(true);
            await expect(customElement(page)).toHaveCount(0);
            expect(await theatreEvents(page)).toEqual(['theatreModeOn', 'theatreModeOff']);
        });

        for (const [name, options] of Object.entries({
            'the element does not exist': { ...theatreAdvanced, theatreElement: 'missing-element' },
            'there is no classToApply': { theatreElement: theatreAdvanced.theatreElement },
        })) {
            test(`should use the default theatre mode when ${name}`, async ({ page }) => {
                await open(page, { theatreAdvanced: options });

                await clickControl(page, 'theatre');
                await expect(player(page)).toHaveClass(/fluid_theatre_mode/);
                await expectBox(page, { x: 0, y: 0, width: 1280, height: 432 });

                await clickControl(page, 'theatre');
                await expectBox(page, NORMAL_BOX);
            });
        }
    });

    test.describe('switching display modes', () => {
        const theatreSettings = { height: '400px' };
        const THEATRE_BOX = { x: 0, y: 0, width: 1280, height: 400 };

        test('should go from fullscreen to theatre mode and back to normal', async ({ page }) => {
            await open(page, { theatreSettings });

            await clickControl(page, 'fullscreen');
            await expect.poll(() => isFullscreen(page)).toBe(true);

            await clickControl(page, 'theatre');
            await expect.poll(() => isFullscreen(page)).toBe(false);
            await expectBox(page, THEATRE_BOX);

            await clickControl(page, 'theatre');
            await expectBox(page, NORMAL_BOX);
        });

        test('should go from theatre mode to the miniplayer and back to normal', async ({ page }) => {
            await open(page, { theatreSettings });

            await clickControl(page, 'theatre');
            await expectBox(page, THEATRE_BOX);

            await clickControl(page, 'mini_player');
            await expect(player(page)).toHaveClass(/fluid_mini_player_mode(\s|$)/);
            await expect(player(page)).not.toHaveClass(/fluid_theatre_mode/);
            await expect.poll(async () => (await player(page).boundingBox())!.width).toBe(400);
            expect(await theatreEvents(page)).toEqual(['theatreModeOn', 'theatreModeOff']);

            await page.evaluate(() => (window as any).instance.toggleMiniPlayer(false));
            await expectBox(page, NORMAL_BOX);
        });
    });

    test.describe('during a linear ad', () => {
        const theatreSettings = { height: '400px' };
        let tracked: string[];

        test.beforeEach(async ({ page }) => {
            tracked = [];
            await page.context().route('http://www.example.com/**', (route) => {
                tracked.push(route.request().url().replace(TRACKING_BASE, ''));
                return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
            });
        });

        const sizeEvents = () => tracked.filter((name) => ['fullscreen', 'playerExpand', 'playerCollapse'].includes(name));

        const startAd = async (page: Page) => {
            await open(page, { theatreSettings }, TRACKED_AD);
            await page.locator('.fluid_initial_play').click();
            await expect.poll(() => tracked).toContain('start');
            expect(sizeEvents()).toEqual([]);
        };

        const expectAdPlaying = (page: Page) => expect.poll(() => page.locator('video').evaluate(
            (video: HTMLVideoElement) => video.currentSrc.includes('ad_15s.mp4') && !video.paused
        )).toBe(true);

        /** Give an event that shouldn't be there the time to be sent */
        const expectSizeEvents = async (page: Page, expected: string[]) => {
            await expect.poll(sizeEvents).toEqual(expected);
            await page.waitForTimeout(300);
            expect(sizeEvents()).toEqual(expected);
        };

        test('should track playerExpand and playerCollapse, and keep the ad playing', async ({ page }) => {
            await startAd(page);

            await clickControl(page, 'theatre');
            await expectBox(page, { x: 0, y: 0, width: 1280, height: 400 });
            await expectSizeEvents(page, ['playerExpand']);
            await expectAdPlaying(page);

            await clickControl(page, 'theatre');
            await expectBox(page, NORMAL_BOX);
            await expectSizeEvents(page, ['playerExpand', 'playerCollapse']);
            await expectAdPlaying(page);
        });

        test('should track one playerCollapse from fullscreen to theatre mode', async ({ page }) => {
            await startAd(page);

            await clickControl(page, 'fullscreen');
            await expect.poll(() => isFullscreen(page)).toBe(true);
            await expect.poll(() => sizeEvents().sort()).toEqual(['fullscreen', 'playerExpand']);

            tracked = [];
            await clickControl(page, 'theatre');
            await expect.poll(() => isFullscreen(page)).toBe(false);
            await expectSizeEvents(page, ['playerCollapse']);
        });

        test('should track one playerCollapse from theatre mode to the miniplayer', async ({ page }) => {
            await startAd(page);

            await clickControl(page, 'theatre');
            await expectSizeEvents(page, ['playerExpand']);

            await clickControl(page, 'mini_player');
            await expect(player(page)).toHaveClass(/fluid_mini_player_mode(\s|$)/);
            await expectSizeEvents(page, ['playerExpand', 'playerCollapse']);
        });

        test('should stay in theatre mode when the content starts after the ad', async ({ page }) => {
            await open(page, { theatreSettings }, SKIPPABLE_AD);
            await clickControl(page, 'theatre');
            await page.locator('.fluid_initial_play').click();
            await skipAd(page);

            await page.waitForFunction(() => {
                const video = document.querySelector('video') as HTMLVideoElement;
                return video.currentSrc.includes('content_60s.mp4') && !video.paused && video.currentTime > 0.5;
            });
            await expectBox(page, { x: 0, y: 0, width: 1280, height: 400 });
            expect(await theatreEvents(page)).toEqual(['theatreModeOn']);
        });
    });
});
