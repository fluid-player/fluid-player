import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';
import { skipAd } from './functions/ads';

const AD_360 = 'ad_360_10s.mp4';
const CONTENT = 'content_360_30s.mp4';
const VAST_2D = '/static/e2e/vast_linear_2d.xml';
const AD_CONTROLS = ['.skip_button', '.fluid_ad_cta', '.fluid_ad_playing'];

/**
 * Ads on 360 content (layoutControls.showCardBoardView)
 *
 * The VR view doesn't show the picture of the ad yet (FP-457), so these tests only check
 * the player element, the ad controls and the tracking.
 */
test.describe('ads in VR', () => {

    test.beforeEach(() => {
        console.log(`Running ${test.info().title}`);
    });

    test('360 preRoll: should play before the content and track the whole ad once, in order', async ({ page }) => {
        const requests = await openPlayer(page, [{ roll: 'preRoll' }]);
        await play(page);
        await waitForSource(page, AD_360);
        await expect(time(page)).toHaveText(/^AD : 00:0\d \/ 00:10$/);

        await waitForSource(page, CONTENT, 20000);
        await waitForVideoToPlay(video(page));
        await expect(time(page)).toHaveText(/^00:0\d \/ 00:30$/);
        await expectNoAdControls(page);
        expect(requests).toEqual(['impression', 'start', 'firstQuartile', 'midpoint', 'thirdQuartile', 'complete']);
    });

    test('360 preRoll: only the CTA button should open the landing page, so the viewer can drag the view', async ({ page }) => {
        const requests = await openPlayer(page, [{ roll: 'preRoll' }]);
        await play(page);
        await waitForSource(page, AD_360);
        await expect(page.locator('.fluid_ad_cta')).toContainText('http://www.example.com/landing');

        const yaw = () => page.evaluate(() => (window as any).fluidPlayerDebug[0].internals.vrViewer.getPosition().yaw);
        const yawBefore = await yaw();
        const box = (await video(page).boundingBox())!;
        await page.mouse.move(box.x + 300, box.y + 200);
        await page.mouse.down();
        await page.mouse.move(box.x + 450, box.y + 200, { steps: 5 });
        await page.mouse.up();
        await expect.poll(yaw).not.toBe(yawBefore);
        await page.mouse.click(box.x + 300, box.y + 200);
        expect(await isPaused(page)).toBe(false);
        expect(page.context().pages()).toHaveLength(1);

        const popup = page.waitForEvent('popup');
        await page.locator('.fluid_ad_cta').click();
        await expect(await popup).toHaveURL('http://www.example.com/landing');
        expect(await isPaused(page)).toBe(true);
        expect(requests.filter((name) => name === 'landing')).toHaveLength(1);
        await expect.poll(() => requests.filter((name) => name === 'click-tracking')).toHaveLength(1);
    });

    test('360 preRoll: should be skippable outside VR mode', async ({ page }) => {
        const requests = await openPlayer(page, [{ roll: 'preRoll' }]);
        await play(page);
        await skipAd(page);

        await waitForSource(page, CONTENT);
        await waitForVideoToPlay(video(page));
        await expectNoAdControls(page);
        await expect.poll(() => requests.filter((name) => name === 'skip')).toHaveLength(1);
        expect(requests).not.toContain('complete');
    });

    test('should hide the ad controls when the viewer enters VR mode during an ad, and show them again after', async ({ page }) => {
        const requests = await openPlayer(page, [{ roll: 'preRoll', adText: 'Advertisement' }]);
        await play(page);
        await waitForSource(page, AD_360);
        await expectAdControls(page, true);

        await toggleVr(page);
        await expectAdControls(page, false);
        await expect(page.locator('.ad_countdown')).toBeHidden();
        await expect(times(page)).toHaveText([/^AD : 00:0\d \/ 00:10$/, /^AD : 00:0\d \/ 00:10$/]);
        expect(await isPaused(page)).toBe(false);

        await toggleVr(page);
        await expectAdControls(page, true);
        await expect(times(page)).toHaveCount(1);
        expect(await isPaused(page)).toBe(false);
        expect(requests.filter((name) => name === 'impression')).toHaveLength(1);

        // The skip button still works
        await page.locator('.js-skipHref').click();
        await waitForSource(page, CONTENT);
    });

    test('should pause and resume the ad with the control bar of either eye', async ({ page }) => {
        const requests = await openPlayer(page, [{ roll: 'preRoll' }]);
        await play(page);
        await waitForSource(page, AD_360);
        await toggleVr(page);
        const buttons = page.locator('.fluid_control_playpause');
        await expect(buttons).toHaveCount(2);
        await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(1.2);

        await buttons.nth(1).click();
        await expect.poll(() => isPaused(page)).toBe(true);
        await expect.poll(() => requests).toContain('pause');

        await buttons.nth(0).click();
        await expect.poll(() => isPaused(page)).toBe(false);
        await expect.poll(() => requests).toContain('resume');
        expect(requests.filter((name) => name === 'pause' || name === 'resume')).toEqual(['pause', 'resume']);
    });

    test('should not show the controls of an ad that starts in VR mode, and stay in VR mode after it', async ({ page }) => {
        const requests = await openPlayer(page, [{ roll: 'preRoll', adText: 'Advertisement' }]);
        await toggleVr(page);
        await play(page);
        await waitForSource(page, AD_360);
        await expect(times(page)).toHaveText([/^AD : /, /^AD : /]);
        for (const control of AD_CONTROLS) {
            await expect(page.locator(control)).toBeAttached();
        }
        await expectAdControls(page, false);
        await expect(page.locator('.ad_countdown')).toBeHidden();

        await waitForSource(page, CONTENT, 20000);
        await waitForVideoToPlay(video(page));
        await expect(times(page)).toHaveText([/^00:0\d \/ 00:30$/, /^00:0\d \/ 00:30$/]);
        await expect(page.locator('.fluid_video_wrapper')).toHaveClass(/fluid_vr_active/);
        await expectNoAdControls(page);
        expect(requests).toEqual(['impression', 'start', 'firstQuartile', 'midpoint', 'thirdQuartile', 'complete']);
    });

    test('360 midRoll: should continue the content where it was', async ({ page }) => {
        const requests = await openPlayer(page, [{ roll: 'midRoll', timer: 4 }]);
        await play(page);
        await waitForSource(page, AD_360, 20000);
        await skipAd(page);

        await waitForSource(page, CONTENT);
        await waitForVideoToPlay(video(page));
        // The player goes back one second after a midRoll
        await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(2.5);
        expect(await getVideoCurrentTime(video(page))).toBeLessThan(8);
        expect(requests.filter((name) => name === 'impression')).toHaveLength(1);
    });

    for (const roll of ['preRoll', 'midRoll']) {
        test(`2D ${roll}: should be dropped with error 403, without an impression, and the content should play`, async ({ page }) => {
            const requests = await openPlayer(page, [{ roll, timer: 2, vastTag: VAST_2D }]);
            await play(page);

            await expect.poll(() => requests, { timeout: 15000 }).toEqual(['error?code=403']);
            await waitForSource(page, CONTENT);
            await expect.poll(() => getVideoCurrentTime(video(page)), { timeout: 15000 }).toBeGreaterThan(4);
            await expectNoAdControls(page);
            expect(requests).toEqual(['error?code=403']);
        });
    }

    test('overlay ads are not supported: should not be shown or tracked', async ({ page }) => {
        const requests = await openPlayer(page, [{ roll: 'midRoll', timer: 2, vastTag: '/static/vast_nonlinear_e2e.xml' }]);
        const vast = page.waitForResponse(/vast_nonlinear_e2e\.xml/);
        await play(page);
        await vast;

        await expect.poll(() => getVideoCurrentTime(video(page)), { timeout: 15000 }).toBeGreaterThan(4);
        await expect(page.locator('.fluid_nonLinear_ad')).toHaveCount(0);
        expect(requests).toEqual([]);
    });
});

const video = (page: Page) => page.locator('#fluid-player-e2e-case');

const times = (page: Page) => page.locator('.fluid_control_duration');

const time = (page: Page) => times(page).first();

const isPaused = (page: Page) => video(page).evaluate((element: HTMLVideoElement) => element.paused);

/**
 * Open the player with the given ads and wait until the VR view is ready
 *
 * @returns the names of the requested tracking and landing pages, in order. Fills up while the test runs
 */
async function openPlayer(page: Page, ads: object[]): Promise<string[]> {
    const requests: string[] = [];
    await page.context().route('http://www.example.com/**', (route) => {
        requests.push(route.request().url().replace('http://www.example.com/', ''));
        return route.fulfill({ status: 200, body: '' });
    });

    await page.goto(`/ads_vr.html?ads=${encodeURIComponent(JSON.stringify(ads))}`);
    // The VR code is loaded separately
    await page.waitForFunction(() => {
        const viewer = (window as any).fluidPlayerDebug[0].internals.vrViewer;
        return viewer && viewer.getPlugin('video').video;
    });
    return requests;
}

const play = (page: Page) => page.locator('.fluid_control_playpause').first().click();

const toggleVr = (page: Page) => page.locator('.fluid_control_cardboard').first().click();

/**
 * Wait until the player element plays the given file
 */
async function waitForSource(page: Page, file: string, timeout = 10000): Promise<void> {
    await expect.poll(() => video(page).evaluate((element: HTMLVideoElement) => {
        return element.readyState > 0 ? element.currentSrc.split('/').pop() : '';
    }), { timeout }).toBe(file);
}

async function expectAdControls(page: Page, visible: boolean): Promise<void> {
    for (const control of AD_CONTROLS) {
        await expect(page.locator(control)).toBeVisible({ visible });
    }
}

async function expectNoAdControls(page: Page): Promise<void> {
    await expect(page.locator([...AD_CONTROLS, '.ad_countdown'].join())).toHaveCount(0);
}
