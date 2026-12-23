import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, getVideoDuration, setVideoCurrentTime, waitForVideoToPlay } from './functions/video';
import { skipAd } from './functions/ads';

/**
 * The suggested videos show when the content ends. Selecting one loads its sources, subtitles and ads in the same
 * player. Its `configUrl`, if it has one, is the list to show when that video ends.
 */
const MAIN = 'content_60s.mp4';
const WITH_SUBTITLES = 'With qualities and subtitles'; // content_360_30s.mp4 and content_vertical_20s.mp4
const WITH_CONFIG_URL = 'With its own suggestions'; // content_vertical_20s.mp4

test.describe('selecting a suggested video', () => {
    let impressions: number;

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        impressions = 0;

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) => {
            if (route.request().url().endsWith('/impression')) {
                impressions++;
            }
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });
    });

    const player = (page: Page) => page.locator('#fluid_video_wrapper_fluid-player-e2e-case');
    const video = (page: Page) => page.locator('video');
    const grid = (page: Page) => page.locator('.suggested_tile_grid');
    const tileTitles = (page: Page) => grid(page).locator('.suggested_tile_title');

    const start = async (page: Page, query = '') => {
        const list = page.waitForResponse(/suggested_videos_first\.json/);
        await page.goto(`/suggested_videos_selection.html${query}`);
        await list;
        await player(page).click();
    };

    const waitForSource = async (page: Page, file: string) => {
        await expect
            .poll(() => video(page).evaluate((v: HTMLVideoElement) => v.currentSrc), { timeout: 15000 })
            .toContain(file);
        await waitForVideoToPlay(video(page));
    };

    const playToEnd = async (page: Page) => {
        await setVideoCurrentTime(video(page), (await getVideoDuration(video(page))) - 1);
        await expect(grid(page)).toBeVisible({ timeout: 10000 });
    };

    const select = async (page: Page, title: string) => {
        await grid(page).locator('.suggested_tile', { hasText: title }).click();
        await expect(grid(page)).toHaveCount(0);
    };

    test('should play the selected video from the start, with its own quality menu', async ({ page }) => {
        await start(page);
        await waitForSource(page, MAIN);
        const qualityButton = page.locator('.fluid_control_video_source');
        await expect(qualityButton).toBeHidden(); // The main video has one source
        await playToEnd(page);
        await expect(tileTitles(page)).toHaveCount(12);

        await select(page, WITH_SUBTITLES);
        await waitForSource(page, 'content_360_30s.mp4');
        expect(await getVideoCurrentTime(video(page))).toBeLessThan(5);
        expect(await getVideoDuration(video(page))).toBeCloseTo(30, 0);
        await expect(page.locator('.fluid_control_duration')).toContainText('00:30');

        // The second source of the selected video can be picked too
        await player(page).hover();
        await qualityButton.click();
        await expect(page.locator('.fluid_video_source_list_item')).toHaveText(['360p', '480p']);
        await page.locator('.fluid_video_source_list_item', { hasText: '480p' }).click();
        await waitForSource(page, 'content_vertical_20s.mp4');
    });

    test('should replace the subtitles with those of the selected video', async ({ page }) => {
        await start(page);
        await waitForSource(page, MAIN);
        const items = page.locator('.fluid_subtitle_list_item:has(.subtitle_button_icon)'); // Not the font size button
        const selected = page.locator('.fluid_subtitle_list_item:has(.subtitle_selected)');
        await expect(items).toHaveText(['OFF', 'Main video']);
        await playToEnd(page);

        await select(page, WITH_SUBTITLES);
        await waitForSource(page, 'content_360_30s.mp4');
        await expect(items).toHaveText(['OFF', 'Deutsch', 'English']);
        await expect(selected).toHaveText('English'); // Its default track

        await setVideoCurrentTime(video(page), 15.5);
        await expect(page.locator('.fluid_subtitles_container', { hasText: 'At the left we can see' })).toBeVisible();
    });

    test('should show the list of the selected video when that video ends', async ({ page }) => {
        await start(page);
        await waitForSource(page, MAIN);
        await playToEnd(page);
        await expect(tileTitles(page).nth(2)).toHaveText('First list 3');

        const nextList = page.waitForResponse(/suggested_videos_next\.json/);
        await select(page, WITH_CONFIG_URL);
        await nextList;
        await waitForSource(page, 'content_vertical_20s.mp4');
        await playToEnd(page);
        await expect(tileTitles(page)).toHaveText(Array.from({ length: 12 }, (_, i) => `Next list ${i + 1}`));

        // These have no configUrl, so the same list shows again
        await select(page, 'Next list 4');
        await waitForSource(page, 'content_360_30s.mp4');
        await playToEnd(page);
        await expect(tileTitles(page).first()).toHaveText('Next list 1');
    });

    test('should play the preRoll again before the selected video', async ({ page }) => {
        await start(page, '?preRoll');
        await waitForSource(page, 'ad_5s.mp4');
        await skipAd(page);
        await waitForSource(page, MAIN);
        await expect.poll(() => impressions).toBeGreaterThan(0);
        const impressionsBefore = impressions;
        await playToEnd(page);

        await select(page, WITH_CONFIG_URL);
        await waitForSource(page, 'ad_5s.mp4');
        await expect.poll(() => impressions).toBeGreaterThan(impressionsBefore);
        await skipAd(page);
        await waitForSource(page, 'content_vertical_20s.mp4');
        expect(await getVideoCurrentTime(video(page))).toBeLessThan(5);
        await expect(grid(page)).toHaveCount(0);
    });

    test('should close the list when the viewer replays or seeks instead', async ({ page }) => {
        await start(page);
        await waitForSource(page, MAIN);
        await playToEnd(page);

        await page.locator('.fluid_control_playpause').click();
        await expect(grid(page)).toHaveCount(0);
        await waitForSource(page, MAIN);
        await expect.poll(() => getVideoCurrentTime(video(page))).toBeLessThan(5);

        // It shows again at the next end, and seeking closes it too
        await playToEnd(page);
        const bar = page.locator('.fluid_controls_progress_container');
        const { width, height } = (await bar.boundingBox())!;
        await bar.click({ position: { x: width / 2, y: height / 2 } });
        await expect(grid(page)).toHaveCount(0);
        await expect.poll(() => getVideoCurrentTime(video(page))).toBeLessThan(40);
        expect(await getVideoCurrentTime(video(page))).toBeGreaterThan(25);
    });
});
