import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { getVideoCurrentTime, setVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * Quality menu of a video with one MP4 file per quality. HLS and DASH have their own specs:
 * there the streaming library switches, here the player loads another file and restores the position itself.
 */
const AD_MEDIA = 'ad_5s.mp4';

test.describe('MP4 quality switching', () => {

    test.beforeEach(() => {
        console.log(`Running ${test.info().title}`);
    });

    test('should list the sources in order with an HD mark, and select the first one', async ({ page }) => {
        await openPlayer(page);

        await expect(menu(page)).toBeHidden();
        await qualityButton(page).click();
        await expect(menu(page)).toBeVisible();

        await expect(items(page)).toHaveText(['1080p', '720p', '480p']);
        await expect(items(page).filter({ has: page.locator('.fp_hd_source') })).toHaveText(['1080p', '720p']);
        await expectQuality(page, '1080p');
    });

    test('should close the menu when the mouse leaves it, without switching', async ({ page }) => {
        await openPlayer(page);

        await qualityButton(page).click();
        await items(page).last().hover();
        await expect(menu(page)).toBeVisible();

        await page.locator('video').hover({ position: { x: 10, y: 10 } });
        await expect(menu(page)).toBeHidden();
        await expectQuality(page, '1080p');
    });

    test('should continue playing at the same position in the chosen quality', async ({ page }) => {
        const video = page.locator('video');
        await openPlayer(page);
        await play(page);
        await setVideoCurrentTime(video, 20);

        await chooseQuality(page, '480p');

        await expect(menu(page)).toBeHidden();
        await expectQuality(page, '480p');
        await waitForVideoToPlay(video);
        // Playing on from the old position, not just placed there
        await expect.poll(() => getVideoCurrentTime(video)).toBeGreaterThan(20.5);
        expect(await getVideoCurrentTime(video)).toBeLessThan(30);
    });

    test('should stay paused at the same position when switching a paused video', async ({ page }) => {
        const video = page.locator('video');
        await openPlayer(page);
        await play(page);
        await page.locator('.fluid_button_pause').click();
        await setVideoCurrentTime(video, 20);

        await chooseQuality(page, '720p');

        await expectQuality(page, '720p');
        await expect.poll(() => getVideoCurrentTime(video)).toBe(20);
        // A video that wrongly starts needs a moment to get going
        await page.waitForTimeout(500);
        expect(await getVideoCurrentTime(video)).toBe(20);
        await expect(page.locator('.fluid_control_playpause').first()).toHaveClass(/fluid_button_play/);
    });

    test('should remember the chosen quality for the next visit', async ({ page }) => {
        await openPlayer(page);
        await chooseQuality(page, '480p');
        await expectQuality(page, '480p');

        await page.reload();

        await expectQuality(page, '480p');
        await expect(menu(page)).toBeHidden();
        // Restoring the quality must not start the video
        await expect(page.locator('.fluid_control_playpause').first()).toHaveClass(/fluid_button_play/);
    });

    test('persistentSettings.quality: false should start with the first source on the next visit', async ({ page }) => {
        await openPlayer(page, { controls: { persistentSettings: { quality: false } } });
        await chooseQuality(page, '480p');
        await expectQuality(page, '480p');

        await page.reload();

        await waitForMetadata(page);
        await expectQuality(page, '1080p');
    });

    test('should only offer sources with a title, and no menu when one is left', async ({ page }) => {
        const [first, second, third] = ['1080p', '720p', '480p'].map((title) => ({ src: mediaUrl(title), type: 'video/mp4', title }));
        const withoutTitle = { src: mediaUrl('untitled'), type: 'video/mp4' };

        await openPlayer(page, { sources: [first, withoutTitle, third] });
        await qualityButton(page).click();
        await expect(items(page)).toHaveText(['1080p', '480p']);

        await openPlayer(page, { sources: [second, withoutTitle] });
        await expect(page.locator('.fluid_control_playpause').first()).toBeVisible();
        await expect(qualityButton(page)).toBeHidden();
    });

    test('download button should download the quality that is chosen', async ({ page }) => {
        await openPlayer(page, { controls: { allowDownload: true } });
        const download = async () => {
            const [file] = await Promise.all([
                page.waitForEvent('download'),
                page.locator('.fluid_control_download').click(),
            ]);
            return new URL(file.url()).pathname + new URL(file.url()).search;
        };

        expect(await download()).toBe(mediaUrl('1080p'));

        await chooseQuality(page, '480p');
        await expectQuality(page, '480p');
        expect(await download()).toBe(mediaUrl('480p'));
    });

    test('should play the content in the quality chosen before the preRoll', async ({ page }) => {
        await openPlayer(page, { ads: [{ roll: 'preRoll' }] });
        await chooseQuality(page, '480p');
        await expectQuality(page, '480p');

        await page.locator('.fluid_button_play').first().click();
        await expect.poll(() => currentFile(page)).toBe(AD_MEDIA);
        await skipAd(page);

        await expectQuality(page, '480p');
        await waitForVideoToPlay(page.locator('video'));
    });

    test('should return to the chosen quality and position after a midRoll', async ({ page }) => {
        const video = page.locator('video');
        await openPlayer(page, { ads: [{ roll: 'midRoll', timer: 4 }] });
        await play(page);
        await page.locator('.fluid_button_pause').click();
        await chooseQuality(page, '720p');
        await expectQuality(page, '720p');
        await play(page);

        await expect.poll(() => currentFile(page), { timeout: 15000 }).toBe(AD_MEDIA);
        await skipAd(page);

        await expectQuality(page, '720p');
        await waitForVideoToPlay(video);
        // The player goes back one second after a midRoll, so the viewer can pick up where they left off
        expect(await getVideoCurrentTime(video)).toBeGreaterThanOrEqual(3);
        expect(await getVideoCurrentTime(video)).toBeLessThan(10);
    });

    test('should keep an overlay ad on screen while switching', async ({ page }) => {
        const overlay = page.locator('.fluid_nonLinear_ad');
        await openPlayer(page, {
            ads: [{ roll: 'preRoll', vastTag: '/static/vast_nonlinear_e2e.xml', nonLinearDuration: 20 }]
        });
        await play(page);
        await expect(overlay).toBeVisible();

        await chooseQuality(page, '480p');

        await expectQuality(page, '480p');
        await waitForVideoToPlay(page.locator('video'));
        await expect(overlay).toBeVisible();
    });
});

type PageOptions = { sources?: object[], controls?: object, ads?: object[] };

const mediaUrl = (quality: string) => `/static/media/content_60s.mp4?quality=${quality}`;
const qualityButton = (page: Page) => page.locator('.fluid_control_video_source');
const menu = (page: Page) => page.locator('.fluid_video_sources_list');
const items = (page: Page) => page.locator('.fluid_video_source_list_item');

async function openPlayer(page: Page, options: PageOptions = {}) {
    const params = new URLSearchParams(Object.entries(options).map(([name, value]) => [name, JSON.stringify(value)]));
    await page.goto(`/mp4_quality.html?${params}`);
    await waitForMetadata(page);
}

async function waitForMetadata(page: Page) {
    await page.waitForFunction(() => document.querySelector('video')!.readyState >= 1);
}

async function play(page: Page) {
    await page.locator('.fluid_button_play').first().click();
    await waitForVideoToPlay(page.locator('video'));
}

async function chooseQuality(page: Page, quality: string) {
    await qualityButton(page).click();
    await items(page).filter({ hasText: quality }).click();
}

/** File name and query string of the file that is loaded */
function currentFile(page: Page) {
    return page.evaluate(() => document.querySelector('video')!.currentSrc.split('/').pop());
}

/** The file is loaded, and it's the only one marked in the menu */
async function expectQuality(page: Page, quality: string) {
    await expect.poll(() => currentFile(page)).toBe(mediaUrl(quality).split('/').pop());
    await waitForMetadata(page);
    await expect(items(page).filter({ has: page.locator('.source_selected') })).toHaveText([quality]);
}
