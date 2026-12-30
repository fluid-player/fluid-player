import { test, expect } from '@playwright/test';
import { waitForVideoToPlay, setVideoCurrentTime, getVideoDuration } from './functions/video';
import { skipAd } from './functions/ads';

test.describe('suggested videos', () => {

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
    });

    test('should show up in 4x3 grid at the end of the video if it is configured and after postRoll', async ({ page }) => {
        await page.goto('/suggested_videos_e2e.html');

        const fullPlayer = page.locator('#fluid_video_wrapper_fluid-player-e2e-case');
        const video = page.locator('video');
        const suggestedVideosGrid = page.locator('.suggested_tile_grid');

        await fullPlayer.click();
        await waitForVideoToPlay(video);

        // Skip to the last 5 seconds: the player loads the postRoll during the last vastTimeout (5s) of the video
        await setVideoCurrentTime(video, (await getVideoDuration(video)) - 5);

        // The postRoll plays before the suggested videos
        await page.locator('.skip_button').waitFor({ timeout: 15000 });
        await expect(suggestedVideosGrid).not.toBeVisible();
        await skipAd(page);

        // Check the tiles instead of a screenshot: the video behind the grid does not have the same colours on every machine
        const videos = await (await page.request.get('/static/suggested_videos_example_v1.json')).json();
        const tiles = suggestedVideosGrid.locator('.suggested_tile');
        await expect(tiles).toHaveCount(12);

        const columns = new Set<number>();
        const rows = new Set<number>();

        for (let i = 0; i < 12; i++) {
            const tile = tiles.nth(i);
            const thumbnail = tile.locator('.suggested_tile_image');

            await expect(thumbnail).toBeVisible();
            await expect(thumbnail).toHaveAttribute('src', videos[i].thumbnailUrl);
            await expect(thumbnail).not.toHaveJSProperty('naturalWidth', 0); // 0 until the image is loaded, or when it is broken

            // The title only shows on hover
            await tile.hover();
            await expect(tile.locator('.suggested_tile_overlay')).toHaveCSS('opacity', '1');
            await expect(tile.locator('.suggested_tile_title')).toHaveText(videos[i].title);

            const { x, y } = (await tile.boundingBox())!;
            columns.add(Math.round(x));
            rows.add(Math.round(y));
        }

        expect(columns.size).toBe(4);
        expect(rows.size).toBe(3);
    });

});
