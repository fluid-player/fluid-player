import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, getVideoDuration, setVideoCurrentTime, waitForVideoToPlay } from './functions/video';
import { skipAd } from './functions/ads';

/**
 * Selecting a suggested video plans the whole adList again for that video.
 * The look of the list is covered in suggested_videos.spec.ts.
 */
const MAIN = 'content_60s.mp4';
const AD = 'ad_5s.mp4';
const VIDEO_20S = 'content_vertical_20s.mp4';
const VIDEO_30S = 'content_360_30s.mp4';

const LINEAR = '/static/vast_linear_e2e.xml';
const OVERLAY = '/static/vast_nonlinear_e2e.xml'; // Shows for 6 seconds

// The player checks its schedule every 800ms, so an ad can start up to a second late. The rest is for slow machines
const LATE_MARGIN = 2.5;

type Roll = { roll: string; vastTag: string; timer?: number | string };
type Played = { file: string; contentTime: number };

test.describe('ads with suggested videos', () => {
    let tracked: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        test.slow();
        tracked = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) => {
            tracked.push(new URL(route.request().url()).pathname);
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });

        // Log, inside the page, every video that plays, and how far the content was at that point
        await page.addInitScript((ad) => {
            const log: Played[] = [];
            let contentTime = 0;
            let isNewSource = true; // 'playing' is also sent after a pause or a seek
            (window as any).playedVideos = log;

            document.addEventListener('timeupdate', () => {
                const video = document.querySelector('video') as HTMLVideoElement;
                if (!video.currentSrc.includes(ad) && !video.seeking) {
                    contentTime = video.currentTime;
                }
            }, true);
            document.addEventListener('playing', () => {
                const file = document.querySelector('video')!.currentSrc.split('/').pop()!;
                if (isNewSource) {
                    log.push({ file, contentTime });
                    isNewSource = false;
                }
            }, true);
            document.addEventListener('emptied', () => {
                isNewSource = true;
            }, true);
        }, AD);
    });

    const player = (page: Page) => page.locator('#fluid_video_wrapper_fluid-player-e2e-case');
    const video = (page: Page) => page.locator('video');
    const grid = (page: Page) => page.locator('.suggested_tile_grid');
    const overlay = (page: Page) => page.locator('.fluid_nonLinear_ad');
    const count = (path: string) => tracked.filter((trackedPath) => trackedPath === path).length;

    const playedVideos = (page: Page): Promise<Played[]> => page.evaluate(() => (window as any).playedVideos);
    const playedFiles = async (page: Page) => (await playedVideos(page)).map(({ file }) => file);
    const lastAdTime = async (page: Page) => (await playedVideos(page)).filter(({ file }) => file === AD).pop()!.contentTime;

    const start = async (page: Page, adList: Roll[]) => {
        const list = page.waitForResponse(/suggested_videos_ads\.json/);
        await page.goto(`/suggested_videos_ads_e2e.html?adList=${encodeURIComponent(JSON.stringify(adList))}`);
        await list;
        await player(page).click();
    };

    const waitForSource = async (page: Page, file: string) => {
        await expect
            .poll(() => video(page).evaluate((v: HTMLVideoElement) => v.currentSrc), { timeout: 20000 })
            .toContain(file);
        await waitForVideoToPlay(video(page));
    };

    const waitForContentTime = (page: Page, time: number) =>
        expect.poll(() => getVideoCurrentTime(video(page)), { timeout: 20000 }).toBeGreaterThan(time);

    const playToEnd = async (page: Page) => {
        await setVideoCurrentTime(video(page), (await getVideoDuration(video(page))) - 1);
        await expect(grid(page)).toBeVisible({ timeout: 10000 });
    };

    const select = async (page: Page, title: '20 seconds' | '30 seconds') => {
        await grid(page).locator('.suggested_tile', { hasText: title }).first().click();
        await expect(grid(page)).toHaveCount(0);
    };

    const expectAround = (actual: number, expected: number) => {
        expect(actual).toBeGreaterThanOrEqual(expected - 0.3); // timeupdate runs every 250ms, so the log can be behind
        expect(actual).toBeLessThan(expected + LATE_MARGIN);
    };

    test('should play the preRoll, midRoll and postRoll of the selected video, and then show the list', async ({ page }) => {
        await start(page, [
            { roll: 'preRoll', vastTag: LINEAR },
            { roll: 'midRoll', vastTag: LINEAR, timer: 8 },
            { roll: 'postRoll', vastTag: LINEAR },
        ]);
        await waitForSource(page, AD);
        await skipAd(page);
        await waitForSource(page, MAIN);
        await setVideoCurrentTime(video(page), 55); // Past the midRoll, before the VAST of the postRoll loads
        await waitForSource(page, AD);
        await expect(grid(page)).toHaveCount(0);
        await skipAd(page);
        await expect(grid(page)).toBeVisible();
        expect(await playedFiles(page)).toEqual([AD, MAIN, AD]);
        await expect.poll(() => count('/impression')).toBe(2);

        await select(page, '20 seconds');
        await waitForSource(page, AD);
        await skipAd(page);
        await waitForSource(page, VIDEO_20S);
        await waitForSource(page, AD);
        expectAround(await lastAdTime(page), 8);
        await skipAd(page);

        // The selected video continues after its midRoll, not the main video
        await waitForSource(page, VIDEO_20S);
        await setVideoCurrentTime(video(page), 15);
        await waitForSource(page, AD);
        expectAround(await lastAdTime(page), 20);
        await expect(grid(page)).toHaveCount(0);
        await skipAd(page);
        await expect(grid(page)).toBeVisible();

        expect((await playedFiles(page)).slice(3)).toEqual([AD, VIDEO_20S, AD, VIDEO_20S, AD]);
        await expect.poll(() => count('/impression')).toBe(5);
        expect(count('/start')).toBe(5);
    });

    test('should calculate a midRoll percentage from the duration of the selected video', async ({ page }) => {
        await start(page, [{ roll: 'midRoll', vastTag: LINEAR, timer: '30%' }]);
        await waitForSource(page, MAIN);
        await setVideoCurrentTime(video(page), 12);
        await waitForSource(page, AD);
        expectAround(await lastAdTime(page), 18); // 30% of 60 seconds
        await skipAd(page);
        await waitForSource(page, MAIN);
        await playToEnd(page);

        await select(page, '20 seconds');
        await waitForSource(page, VIDEO_20S);
        await waitForSource(page, AD);
        expectAround(await lastAdTime(page), 6); // 30% of 20 seconds
        await skipAd(page);
        await waitForSource(page, VIDEO_20S);
        await expect.poll(() => count('/impression')).toBe(2);
    });

    test('should only play a midRoll in selected videos that are long enough', async ({ page }) => {
        await start(page, [{ roll: 'midRoll', vastTag: LINEAR, timer: 25 }]);
        await waitForSource(page, MAIN);
        await playToEnd(page);

        await select(page, '20 seconds');
        await waitForSource(page, VIDEO_20S);
        await setVideoCurrentTime(video(page), 13);
        await expect(grid(page)).toBeVisible({ timeout: 15000 });
        expect(await playedFiles(page)).toEqual([MAIN, VIDEO_20S]);

        await select(page, '30 seconds');
        await waitForSource(page, VIDEO_30S);
        await setVideoCurrentTime(video(page), 18);
        await waitForSource(page, AD);
        expectAround(await lastAdTime(page), 25);
        await expect.poll(() => count('/impression')).toBe(1);
    });

    test('should show and close an overlay ad during the selected video', async ({ page }) => {
        await start(page, [{ roll: 'midRoll', vastTag: OVERLAY, timer: 5 }]);
        await waitForSource(page, MAIN);
        await playToEnd(page); // The viewer skips the overlay of the main video
        expect(tracked).toEqual([]);

        await select(page, '20 seconds');
        await waitForSource(page, VIDEO_20S);
        await expect(overlay(page)).toHaveCount(0);
        await expect(overlay(page)).toBeVisible({ timeout: 10000 });
        expectAround(await getVideoCurrentTime(video(page)), 5);

        await waitForContentTime(page, 5 + 6 + LATE_MARGIN);
        await expect(overlay(page)).toHaveCount(0);
        for (const event of ['impression', 'start', 'complete']) {
            expect(count(`/nonlinear/${event}`), event).toBe(1);
        }
    });

    test('should show the pause ad when the selected video is paused', async ({ page }) => {
        await start(page, [{ roll: 'onPauseRoll', vastTag: OVERLAY }]);
        await waitForSource(page, MAIN);
        await playToEnd(page);

        await select(page, '20 seconds');
        await waitForSource(page, VIDEO_20S);
        await waitForContentTime(page, 1);
        await expect(overlay(page)).toBeHidden();
        const startsBefore = count('/nonlinear/start');

        await page.locator('.fluid_control_playpause').click();
        await expect(overlay(page)).toBeVisible();
        await expect.poll(() => count('/nonlinear/start')).toBe(startsBefore + 1);

        await page.locator('.fluid_control_playpause').click();
        await expect(overlay(page)).toBeHidden();
        await waitForSource(page, VIDEO_20S);
        await expect.poll(() => count('/nonlinear/complete')).toBeGreaterThan(0);
    });
});
