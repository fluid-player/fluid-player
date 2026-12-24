import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * What the player's own controls do while a linear ad plays: the viewer can't seek or open the content menus,
 * and the control bar, logo and title switch to the ad and back.
 */
const AD_5S = '/static/vast_linear_e2e.xml';
const AD_15S = '/static/e2e/vast_linear_user_tracking.xml';
// Set in ads_player_controls.html
const CONTENT_COLOR = 'rgb(0, 128, 0)';
const AD_COLOR = 'rgb(255, 0, 0)';

test.describe('player controls during ads', () => {
    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) =>
            route.fulfill({ status: 200, contentType: 'text/html', body: '' })
        );
    });

    const progressBar = (page: Page) => page.locator('.fluid_controls_currentprogress');
    const bigPlayButton = (page: Page) => page.locator('.fluid_initial_play');
    const getRate = (page: Page) => page.locator('video').evaluate((video: HTMLVideoElement) => video.playbackRate);

    const waitForFile = async (page: Page, file: RegExp) => {
        await expect.poll(
            () => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentSrc),
            { timeout: 20000 }
        ).toMatch(file);
        await waitForVideoToPlay(page.locator('video'));
    };

    const waitForAd = (page: Page) => waitForFile(page, /\/ad_\d+s\.mp4$/);
    const waitForContent = (page: Page) => waitForFile(page, /\/content_60s\.mp4$/);

    const start = async (page: Page, vastTag: string, options = '') => {
        await page.goto(`/ads_player_controls.html?vastTag=${vastTag}${options}`);
        await page.locator('.fluid_controls_container .fluid_button_play').click();
    };

    /** The control bar hides during playback, moving the mouse over the player brings it back */
    const showControls = async (page: Page) => {
        const box = (await page.locator('.fluid_controls_progress_container').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y - 40);
        await page.mouse.move(box.x + box.width / 2, box.y - 30);
        await expect(page.locator('.fluid_control_duration')).toBeVisible();
    };

    /** Count every seek from now on, including those that would be reverted right away */
    const watchSeeks = async (page: Page) => {
        await page.locator('video').evaluate((video) => {
            (window as any).seeks = 0;
            video.addEventListener('seeking', () => (window as any).seeks++);
        });
        return () => page.evaluate(() => (window as any).seeks as number);
    };

    /** Wait until the ad has played on for a moment, so a late seek would be noticed */
    const letAdPlayOn = async (page: Page) => {
        const video = page.locator('video');
        const time = await getVideoCurrentTime(video);
        await expect.poll(() => getVideoCurrentTime(video)).toBeGreaterThan(time + 0.5);
    };

    /** Pause with the control bar, after the first second: a pause right after buffering doesn't update the buttons */
    const pauseAd = async (page: Page) => {
        await expect.poll(() => getVideoCurrentTime(page.locator('video'))).toBeGreaterThan(1.5);
        await showControls(page);
        await page.locator('.fluid_controls_container .fluid_button_pause').click();
        await expect(page.locator('video')).toHaveJSProperty('paused', true);
    };

    test('should show the time and colour of the ad in the control bar, then those of the content', async ({ page }) => {
        await start(page, AD_5S);
        await waitForAd(page);
        await showControls(page);
        await expect(page.locator('.fluid_control_duration')).toHaveText(/^00:0\d \/ 00:05$/);
        await expect(progressBar(page)).toHaveCSS('background-color', AD_COLOR);

        await waitForContent(page);
        await showControls(page);
        await expect(page.locator('.fluid_control_duration')).toHaveText(/^00:0\d \/ 01:00$/);
        await expect(progressBar(page)).toHaveCSS('background-color', CONTENT_COLOR);
    });

    test('should not seek when the progress bar is clicked or dragged during the ad', async ({ page }) => {
        await start(page, AD_15S);
        await waitForAd(page);
        await showControls(page);
        const getSeeks = await watchSeeks(page);

        const box = (await page.locator('.fluid_controls_progress_container').boundingBox())!;
        const y = box.y + box.height / 2;
        await page.mouse.click(box.x + box.width * 0.9, y);
        await page.mouse.move(box.x + box.width * 0.3, y);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.8, y, { steps: 5 });
        await page.mouse.up();

        await letAdPlayOn(page);
        expect(await getSeeks()).toBe(0);
    });

    test('should ignore the seek keys during the ad, but not the other shortcuts', async ({ page }) => {
        await start(page, AD_15S);
        await waitForAd(page);
        const getSeeks = await watchSeeks(page);

        for (const key of ['ArrowRight', 'ArrowLeft', '5', '9', 'Home', 'End']) {
            await page.keyboard.press(key);
        }
        await letAdPlayOn(page);
        expect(await getSeeks()).toBe(0);

        // Shows that the player does listen to the keyboard
        await page.keyboard.press('m');
        await expect(page.locator('video')).toHaveJSProperty('muted', true);
    });

    for (const { name, button, menu } of [
        { name: 'quality', button: '.fluid_control_video_source', menu: '.fluid_video_sources_list' },
        { name: 'speed', button: '.fluid_control_playback_rate', menu: '.fluid_video_playback_rates' },
        { name: 'subtitles', button: '.fluid_control_subtitles', menu: '.fluid_subtitles_list' },
    ]) {
        test(`should only open the ${name} menu once the content plays`, async ({ page }) => {
            await start(page, AD_5S);
            await waitForAd(page);
            await showControls(page);
            await page.locator(button).click();
            await expect(page.locator(menu)).toBeHidden();
            // The click must have happened during the ad
            await expect(page.locator('video')).toHaveJSProperty('duration', 5);

            await waitForContent(page);
            await showControls(page);
            await page.locator(button).click();
            await expect(page.locator(menu)).toBeVisible();
        });
    }

    test('should play a midRoll at normal speed when the viewer chose another speed', async ({ page }) => {
        await page.goto(`/ads_player_controls.html?roll=midRoll&vastTag=${AD_5S}`);
        await page.locator('.fluid_control_playback_rate').click();
        await page.locator('.fluid_video_playback_rates').getByText('x2', { exact: true }).click();
        await page.locator('.fluid_controls_container .fluid_button_play').click();
        await waitForContent(page);
        expect(await getRate(page)).toBe(2);

        await waitForAd(page);
        expect(await getRate(page)).toBe(1);
    });

    test('should hide the title and logo during the ad and show them again with the content', async ({ page }) => {
        await start(page, AD_5S);
        await waitForAd(page);
        await showControls(page);
        await expect(page.locator('.logo_holder img')).toBeHidden();
        await expect(page.locator('.fp_title')).toBeHidden();

        await waitForContent(page);
        await showControls(page);
        await expect(page.locator('.logo_holder img')).toBeVisible();
        await expect(page.locator('.fp_title')).toBeVisible();
    });

    test('logo.showOverAds: should keep the logo during the ad', async ({ page }) => {
        await start(page, AD_5S, '&showOverAds');
        await waitForAd(page);
        await showControls(page);
        await expect(page.locator('.logo_holder img')).toBeVisible();
        await expect(page.locator('.fp_title')).toBeHidden();
    });

    test('showPlayButton: should show the big play button on a paused ad, and resume the ad with it', async ({ page }) => {
        await start(page, AD_5S, '&showPlayButton');
        await waitForAd(page);
        await expect(bigPlayButton(page)).toBeHidden();

        await pauseAd(page);
        await expect(bigPlayButton(page)).toBeVisible();

        // The transparent click layer of the ad lies on top of the button, so click the position instead of the element
        const box = (await bigPlayButton(page).boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await waitForAd(page);
        await expect(bigPlayButton(page)).toBeHidden();
        expect(page.context().pages()).toHaveLength(1);
    });

    test('showPlayButton: should not show the big play button on a paused ad by default', async ({ page }) => {
        await start(page, AD_15S);
        await waitForAd(page);
        await pauseAd(page);
        await expect(page.locator('.fluid_controls_container .fluid_button_play')).toBeVisible();
        await expect(bigPlayButton(page)).toBeHidden();
    });
});
