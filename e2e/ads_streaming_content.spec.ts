import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { setVideoCurrentTime } from './functions/video';

/**
 * For a linear ad the player detaches hls.js or dash.js from the video element, plays the ad file in it,
 * and attaches a new instance when the content comes back.
 */
// The ad and the content are told apart by their duration, in whole seconds
const CONTENT = 30; // test/static/media/stream
const AD = 5; // test/static/media/ad_5s.mp4, used by vast_linear_e2e.xml
const STREAM_AD = 15; // test/static/media/ad_stream, used by vast_media_hls_only.xml
const MID_ROLL_TIMER = 4; // Set in ads_streaming_content.html

const videoState = (page: Page) => page.evaluate(() => {
    const video = document.querySelector('video') as HTMLVideoElement;
    return { duration: Math.round(video.duration), time: video.currentTime, paused: video.paused, src: video.currentSrc };
});

/** Wait until the media with the given duration plays past the given time */
const waitForPlayback = (page: Page, duration: number, time = 0.5) => page.waitForFunction(([d, t]) => {
    const video = document.querySelector('video') as HTMLVideoElement;
    return Math.round(video.duration) === d && !video.paused && video.currentTime > t;
}, [duration, time], { timeout: 20000 });

/** Records the duration of everything that plays, in order, and the time at which it started. Going back in time counts as a new start */
const recordPlayback = (page: Page) => page.evaluate(() => {
    const played: { duration: number; from: number }[] = [];
    (window as any).played = played;
    const video = document.querySelector('video') as HTMLVideoElement;
    let previousTime = 0;
    video.addEventListener('timeupdate', () => {
        const duration = Math.round(video.duration);
        if (video.paused || !duration) {
            return;
        }
        if (played[played.length - 1]?.duration !== duration || video.currentTime < previousTime) {
            played.push({ duration, from: video.currentTime });
        }
        previousTime = video.currentTime;
    });
});
const getPlayed = (page: Page): Promise<{ duration: number; from: number }[]> => page.evaluate(() => (window as any).played);
const playedDurations = async (page: Page) => (await getPlayed(page)).map(({ duration }) => duration);

/** Whether the player has an hls.js or dash.js instance attached */
const hasStreamer = (page: Page, stream: string) => page.evaluate((name) => !!(window as any).instance[name](), `${stream}Instance`);

const start = async (page: Page, stream: string, query: string) => {
    await page.goto(`/ads_streaming_content.html?stream=${stream}&${query}`);
    await expect.poll(() => hasStreamer(page, stream)).toBe(true);
    await recordPlayback(page);
    await page.locator('.fluid_initial_play').click();
};

const expectStreamPlaying = async (page: Page, stream: string) => {
    expect(await hasStreamer(page, stream)).toBe(true);
    // Played through Media Source Extensions, not handed to the browser
    expect((await videoState(page)).src).toMatch(/^blob:/);
};

test.beforeEach(async ({ page }) => {
    // Answer all ad tracking here, so nothing reaches the network
    await page.context().route('http://www.example.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '' })
    );
});

for (const stream of ['hls', 'dash']) {
    test.describe(`ads on ${stream.toUpperCase()} content`, () => {
        test('should detach the stream for a preRoll and play the content from the start after it', async ({ page }) => {
            await start(page, stream, 'roll=preRoll');

            await waitForPlayback(page, AD);
            expect(await hasStreamer(page, stream)).toBe(false);
            expect((await videoState(page)).src).toMatch(/ad_5s\.mp4$/);

            await waitForPlayback(page, CONTENT, 1.5);
            await expectStreamPlaying(page, stream);
            const played = await getPlayed(page);
            expect(played.map(({ duration }) => duration)).toEqual([AD, CONTENT]);
            expect(played[1].from).toBeLessThan(1);
        });

        test('should resume the content where a midRoll interrupted it', async ({ page }) => {
            test.slow();
            await start(page, stream, 'roll=midRoll');

            await waitForPlayback(page, CONTENT);
            await waitForPlayback(page, AD);
            expect(await hasStreamer(page, stream)).toBe(false);

            await waitForPlayback(page, CONTENT, MID_ROLL_TIMER + 1.5);
            await expectStreamPlaying(page, stream);
            const played = await getPlayed(page);
            expect(played.map(({ duration }) => duration)).toEqual([CONTENT, AD, CONTENT]);
            // The player goes back 1 to 2 seconds after a midRoll
            expect(played[2].from).toBeGreaterThanOrEqual(MID_ROLL_TIMER - 2);
            expect(played[2].from).toBeLessThan(MID_ROLL_TIMER + 1);
        });

        test('should resume the content when a midRoll is skipped', async ({ page }) => {
            test.slow();
            await start(page, stream, 'roll=midRoll');

            await waitForPlayback(page, AD);
            await skipAd(page);

            await waitForPlayback(page, CONTENT, MID_ROLL_TIMER + 1.5);
            await expectStreamPlaying(page, stream);
            const played = await getPlayed(page);
            expect(played.map(({ duration }) => duration)).toEqual([CONTENT, AD, CONTENT]);
            expect(played[2].from).toBeGreaterThanOrEqual(MID_ROLL_TIMER - 2);
        });

        test('should play the content after two preRolls', async ({ page }) => {
            test.slow();
            await start(page, stream, 'roll=preRoll&roll=preRoll');

            await waitForPlayback(page, CONTENT, 1.5);
            await expectStreamPlaying(page, stream);
            expect(await playedDurations(page)).toEqual([AD, AD, CONTENT]);
        });

        test('should go from an HLS ad back to the content', async ({ page }) => {
            test.slow();
            await start(page, stream, 'roll=preRoll&vastTag=/static/e2e/vast_media_hls_only.xml');

            await waitForPlayback(page, STREAM_AD);
            await waitForPlayback(page, CONTENT, 1.5);
            await expectStreamPlaying(page, stream);
            expect(await playedDurations(page)).toEqual([STREAM_AD, CONTENT]);
        });

        test('should let the viewer seek in the content after an ad', async ({ page }) => {
            await start(page, stream, 'roll=preRoll');
            await skipAd(page);
            await waitForPlayback(page, CONTENT);

            await page.evaluate(() => (window as any).instance.skipTo(20));
            await waitForPlayback(page, CONTENT, 21);
            expect((await videoState(page)).time).toBeLessThan(26);
        });
    });
}

test.describe('ads on HLS content only', () => {
    // Not run on DASH: there the postRoll doesn't play when the stream lasts a whole number of seconds
    test('should play a postRoll after the content, then stop at the end of the content', async ({ page }) => {
        test.slow();
        await start(page, 'hls', 'roll=postRoll');

        await waitForPlayback(page, CONTENT);
        await setVideoCurrentTime(page.locator('video'), CONTENT - 3);
        await waitForPlayback(page, AD);
        expect(await hasStreamer(page, 'hls')).toBe(false);

        await expect.poll(async () => (await videoState(page)).duration, { timeout: 15000 }).toBe(CONTENT);
        await page.waitForTimeout(2000);
        const { paused, time } = await videoState(page);
        expect(paused).toBe(true);
        expect(time).toBeGreaterThan(CONTENT - 1.5);
        expect(await playedDurations(page)).toEqual([CONTENT, AD]);
    });

    test('should keep the chosen HLS quality after a midRoll', async ({ page }) => {
        test.slow();
        const level = () => page.evaluate(() => {
            const hls = (window as any).instance.hlsInstance();
            return hls && { height: hls.levels[hls.currentLevel]?.height, auto: hls.autoLevelEnabled };
        });

        await page.goto('/ads_streaming_content.html?stream=hls&roll=midRoll');
        await page.waitForFunction(() => (window as any).instance.hlsInstance()?.levels?.length === 3);
        await page.locator('.fluid_initial_play').click();
        await waitForPlayback(page, CONTENT, 0.3);
        await page.locator('.fluid_control_video_source').click();
        await page.locator('.fluid_video_source_list_item', { hasText: '360p' }).click();
        await expect.poll(level).toEqual({ height: 360, auto: false });

        await waitForPlayback(page, AD);
        await waitForPlayback(page, CONTENT, MID_ROLL_TIMER + 1);
        await expect.poll(level).toEqual({ height: 360, auto: false });
    });
});
