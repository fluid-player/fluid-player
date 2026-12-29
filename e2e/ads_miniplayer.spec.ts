import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { waitForVideoToPlay } from './functions/video';

/**
 * Ads while the player is in the miniplayer. The page has an 800x450 player and a 400x225 miniplayer.
 * An ad has to fit in both, stay usable, and track `playerCollapse` and `playerExpand` when the size changes.
 */
const CONTENT = 'content_60s.mp4';
const AD = 'ad_15s.mp4';
const LINEAR = '/static/e2e/vast_linear_miniplayer.xml';
const OVERLAY = '/static/vast_nonlinear_e2e.xml';

const PLAYER = { width: 800, height: 450 };
const MINI_PLAYER = { width: 400, height: 225 };

const wrapper = '#fluid_video_wrapper_fluid-player-e2e-case';
const clickLayer = '.vast_clickthrough_layer';
const overlay = '.fluid_nonLinear_ad img';
const placeholder = '.fluidplayer-miniplayer-player-placeholder';
const miniPlayerClass = /(^|\s)fluid_mini_player_mode(\s|$)/;

test.describe('ads in the miniplayer', () => {
    let tracked: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        tracked = [];

        // Answer all ad tracking and the landing page here, so nothing reaches the network
        await page.context().route(/^http:\/\/www\.example\.com\//, (route) => {
            tracked.push(new URL(route.request().url()).pathname.replace('/nonlinear', ''));
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });
    });

    const startPlayer = async (page: Page, ads?: object[], options = '') => {
        await page.goto(`/ads_miniplayer.html?${ads ? `ads=${encodeURIComponent(JSON.stringify(ads))}` : ''}${options}`);
        await page.locator(wrapper).click();
        await waitForVideoToPlay(page.locator('video'));
    };

    const startLinearAd = async (page: Page, options = '') => {
        await startPlayer(page, undefined, options);
        await waitForSource(page, AD);
        await waitForVideoToPlay(page.locator('video'));
        await expect.poll(() => tracked).toContain('/start');
    };

    const toggleMiniPlayer = (page: Page, on: boolean) =>
        page.evaluate((state) => (window as any).instance.toggleMiniPlayer(state), on);

    const waitForSource = (page: Page, file: string) => expect
        .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentSrc), { timeout: 20000 })
        .toContain(file);

    const isPaused = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused);

    const getBox = (page: Page, selector: string) => page.locator(selector).evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    });

    /** The click layer has to cover the whole video, not more and not less */
    const expectClickLayerToCoverPlayer = (page: Page) => expect(async () => {
        expect(await getBox(page, clickLayer)).toEqual(await getBox(page, wrapper));
    }).toPass({ timeout: 5000 });

    const expectLinearAdToFill = async (page: Page, size: { width: number; height: number }) => {
        await expect.poll(() => getBox(page, wrapper)).toMatchObject(size);
        await expectClickLayerToCoverPlayer(page);
    };

    const expectOverlayInsidePlayer = async (page: Page) => {
        const player = await getBox(page, wrapper);
        const banner = await getBox(page, overlay);
        expect(banner.x).toBeGreaterThanOrEqual(player.x);
        expect(banner.y).toBeGreaterThanOrEqual(player.y);
        expect(banner.x + banner.width).toBeLessThanOrEqual(player.x + player.width);
        expect(banner.y + banner.height).toBeLessThanOrEqual(player.y + player.height);
        // The banner is 480x90 and has to keep its proportions
        expect(banner.width / banner.height).toBeCloseTo(480 / 90, 0);
    };

    const sizeEvents = () => tracked.filter((path) => /fullscreen|playerExpand|playerCollapse/.test(path));

    test('linear ad: should resize with the player and track playerCollapse and playerExpand', async ({ page }) => {
        await startLinearAd(page);
        await expectLinearAdToFill(page, PLAYER);
        expect(sizeEvents()).toEqual([]);

        await page.locator('.fluid_control_mini_player').click();
        await expect(page.locator(wrapper)).toHaveClass(miniPlayerClass);
        await expectLinearAdToFill(page, MINI_PLAYER);
        await expect.poll(sizeEvents).toEqual(['/playerCollapse']);

        await page.locator('.fluid_control_mini_player').click();
        await expect(page.locator(wrapper)).not.toHaveClass(miniPlayerClass);
        await expectLinearAdToFill(page, PLAYER);
        await expect.poll(sizeEvents).toEqual(['/playerCollapse', '/playerExpand']);
        expect(await isPaused(page)).toBe(false);
    });

    test('linear ad: should open the landing page and pause when it is clicked in the miniplayer', async ({ page, context }) => {
        await startLinearAd(page);
        await toggleMiniPlayer(page, true);

        const landingPage = context.waitForEvent('page');
        await page.locator(clickLayer).click();

        await expect(await landingPage).toHaveURL('http://www.example.com/landing');
        await expect.poll(() => tracked.filter((path) => path === '/click-tracking')).toHaveLength(1);
        await expect.poll(() => isPaused(page)).toBe(true);
        await expect(page.locator(wrapper)).toHaveClass(miniPlayerClass);
    });

    test('linear ad: should continue with the content in the miniplayer after a skip, and stop tracking its size', async ({ page }) => {
        await startLinearAd(page);
        await toggleMiniPlayer(page, true);
        await skipAd(page);

        await waitForSource(page, CONTENT);
        await waitForVideoToPlay(page.locator('video'));
        await expect.poll(() => tracked).toContain('/skip');
        await expect(page.locator(clickLayer)).toHaveCount(0);
        await expect(page.locator(wrapper)).toHaveClass(miniPlayerClass);
        await expect.poll(() => getBox(page, wrapper)).toMatchObject(MINI_PLAYER);

        await toggleMiniPlayer(page, false);
        await expect.poll(() => getBox(page, wrapper)).toMatchObject(PLAYER);
        await page.waitForTimeout(500);
        expect(sizeEvents()).toEqual(['/playerCollapse']);
    });

    test('linear ad: should pause when the miniplayer is closed, and still be there to resume', async ({ page }) => {
        await startLinearAd(page);
        await toggleMiniPlayer(page, true);
        await page.locator('.mini-player-close-button').click();

        await expect(page.locator(wrapper)).not.toHaveClass(miniPlayerClass);
        await expect.poll(() => isPaused(page)).toBe(true);
        await waitForSource(page, AD);
        await expectLinearAdToFill(page, PLAYER);
        await expect.poll(sizeEvents).toEqual(['/playerCollapse', '/playerExpand']);
        await expect.poll(() => tracked).toContain('/pause');

        await page.locator('.fluid_control_playpause').click();
        await waitForVideoToPlay(page.locator('video'));
        await skipAd(page);
        await waitForSource(page, CONTENT);
    });

    test('linear ad: should move to the miniplayer when the viewer scrolls away with autoToggle', async ({ page }) => {
        await startLinearAd(page, '&autoToggle');
        await page.evaluate(() => window.scrollTo(0, 900));

        await expect(page.locator(wrapper)).toHaveClass(miniPlayerClass);
        await expectLinearAdToFill(page, MINI_PLAYER);
        await expect(page.locator(wrapper)).toBeInViewport({ ratio: 1 });
        await expect.poll(sizeEvents).toEqual(['/playerCollapse']);
        expect(await isPaused(page)).toBe(false);
    });

    test('linear ad: should only track fullscreen and playerExpand when going from the miniplayer to fullscreen', async ({ page }) => {
        await startLinearAd(page);
        await toggleMiniPlayer(page, true);
        await expect.poll(sizeEvents).toEqual(['/playerCollapse']);

        await page.locator('.fluid_control_fullscreen').click();
        await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
        await expect(page.locator(wrapper)).not.toHaveClass(miniPlayerClass);
        await expect(page.locator(placeholder)).toHaveCount(0);
        await expect.poll(async () => (await getBox(page, clickLayer)).width).toBeGreaterThan(PLAYER.width);
        await expectClickLayerToCoverPlayer(page);

        await expect.poll(() => sizeEvents().sort()).toEqual(['/fullscreen', '/playerCollapse', '/playerExpand']);
    });

    test('linear midRoll: should fit when it starts in the miniplayer, and when the player is restored', async ({ page }) => {
        await startPlayer(page, [{ roll: 'midRoll', timer: 6, vastTag: LINEAR }]);
        await toggleMiniPlayer(page, true);
        await waitForSource(page, AD);
        await expectLinearAdToFill(page, MINI_PLAYER);
        // The player was already small when the ad started
        expect(sizeEvents()).toEqual([]);

        await page.locator(placeholder).click();
        await expectLinearAdToFill(page, PLAYER);
        await expect.poll(sizeEvents).toEqual(['/playerExpand']);
    });

    test('overlay: should shrink to fit the miniplayer and get its own size back', async ({ page }) => {
        await startPlayer(page, [{ roll: 'preRoll', vastTag: OVERLAY, nonLinearDuration: 20 }]);
        await expect.poll(() => getBox(page, overlay)).toMatchObject({ width: 480, height: 90 });

        for (const round of [1, 2]) {
            await toggleMiniPlayer(page, true);
            await expect.poll(async () => (await getBox(page, overlay)).width).toBeLessThan(MINI_PLAYER.width);
            await expectOverlayInsidePlayer(page);

            await toggleMiniPlayer(page, false);
            await expect.poll(() => getBox(page, overlay)).toMatchObject({ width: 480, height: 90 });
            await expect.poll(sizeEvents).toEqual(Array(round).fill(['/playerCollapse', '/playerExpand']).flat());
        }
        await expectOverlayInsidePlayer(page);
    });

    test('overlay: should close in the miniplayer while the content keeps playing there', async ({ page }) => {
        await startPlayer(page, [{ roll: 'preRoll', vastTag: OVERLAY, nonLinearDuration: 20 }]);
        await expect(page.locator(overlay)).toBeVisible();
        await toggleMiniPlayer(page, true);
        await page.locator('.fluid_nonLinear_ad .close_button').click();

        await expect(page.locator(overlay)).toHaveCount(0);
        await expect.poll(() => tracked).toContain('/close');
        await expect(page.locator(wrapper)).toHaveClass(miniPlayerClass);
        expect(await isPaused(page)).toBe(false);
    });

    test('overlay: should fit when it appears in the miniplayer', async ({ page }) => {
        await startPlayer(page, [{ roll: 'midRoll', timer: 6, vastTag: OVERLAY, nonLinearDuration: 20 }]);
        await toggleMiniPlayer(page, true);
        await expect(page.locator(overlay)).toBeVisible({ timeout: 15000 });
        await expectOverlayInsidePlayer(page);
    });

    test.describe('on a small touch screen', () => {
        test.use({ viewport: { width: 500, height: 800 }, hasTouch: true });

        test('linear ad: should only show the countdown, and return to the player on a tap', async ({ page }) => {
            await startLinearAd(page);
            await toggleMiniPlayer(page, true);

            // Half of the screen, in 16:9
            await expect.poll(() => getBox(page, wrapper)).toMatchObject({ width: 250, height: 141 });
            await expect(page.locator('.ad_countdown')).toBeVisible();
            await expect(page.locator(clickLayer)).toBeHidden();
            await expect(page.locator('.skip_button')).toBeHidden();

            await page.locator('.disable-mini-player-mobile').tap();
            await expect(page.locator(wrapper)).not.toHaveClass(miniPlayerClass);
            await expectLinearAdToFill(page, PLAYER);
            await expect(page.locator('.skip_button')).toBeVisible();
            await expect.poll(sizeEvents).toEqual(['/playerCollapse', '/playerExpand']);
            expect(tracked).not.toContain('/click-tracking');
            expect(await isPaused(page)).toBe(false);
        });
    });
});
