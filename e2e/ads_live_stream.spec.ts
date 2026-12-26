import { readFileSync } from 'fs';
import { join } from 'path';
import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';

/**
 * Live HLS streams, as the content around ads and as the ad itself.
 *
 * A live stream can't be a static file, so these tests turn the on-demand test streams into live ones:
 * the playlists start with a few segments, get a new one every 2 seconds, and don't have the end marker.
 */
// VAST 4.0 spec reference: IAB VAST 4.0, "Tracking" section (~p.19).
// Quartile and complete events depend on the duration of the ad, which isn't known while it's live.
const SEGMENT_SECONDS = 2;
const TRACKING_BASE = 'http://www.example.com/tracking/';

const CONTENT_STREAM = 'stream'; // 15 segments, 30 seconds
const AD_STREAM = 'ad_stream'; // 8 segments, 15 seconds. Used by vast_live_ad.xml
const AD_MP4 = 'ad_5s.mp4'; // Used by vast_linear_e2e.xml
const CONTENT_MP4 = 'content_60s.mp4';

const LINEAR_VAST = '/static/vast_linear_e2e.xml';
const LIVE_AD_VAST = '/static/e2e/vast_live_ad.xml';

type LiveOptions = {
    /** Number of segments when the stream is first requested */
    initial: number;
    /** Maximum number of segments in the playlist: older ones are removed, like in most live streams */
    window?: number;
    /** The live stream ends after this number of segments */
    endAfter?: number;
};

const makeLive = async (page: Page, stream: string, { initial, window = Infinity, endAfter = Infinity }: LiveOptions) => {
    let startedAt = 0;

    await page.route(`**/static/media/${stream}/media_*.m3u8`, (route) => {
        startedAt = startedAt || Date.now();
        const file = new URL(route.request().url()).pathname.split('/').pop() as string;
        const playlist = readFileSync(join(__dirname, '../test/static/media', stream, file), 'utf8');
        const [header, ...segments] = playlist.replace('#EXT-X-ENDLIST', '').trim().split('#EXTINF:');

        const published = initial + Math.floor((Date.now() - startedAt) / 1000 / SEGMENT_SECONDS);
        const last = Math.min(published, endAfter, segments.length);
        const first = Math.max(0, last - window);

        return route.fulfill({
            contentType: 'application/vnd.apple.mpegurl',
            body: header.replace('#EXT-X-MEDIA-SEQUENCE:1', `#EXT-X-MEDIA-SEQUENCE:${first + 1}`)
                + segments.slice(first, last).map((segment) => `#EXTINF:${segment.trim()}\n`).join('')
                + (published >= endAfter ? '#EXT-X-ENDLIST\n' : ''),
        });
    });
};

const videoState = (page: Page) => page.evaluate(() => {
    const video = document.querySelector('video') as HTMLVideoElement;
    return { src: video.currentSrc, time: video.currentTime, paused: video.paused };
});

/** Wait until the given source plays past the given time. hls.js plays from a blob URL */
const waitForPlayback = (page: Page, src: string, time = 0.5) => page.waitForFunction(([s, t]) => {
    const video = document.querySelector('video') as HTMLVideoElement;
    return video.currentSrc.includes(s as string) && !video.paused && video.currentTime > (t as number);
}, [src, time], { timeout: 20000 });

const liveIndicator = (page: Page) => page.locator('.fluid_button_live_indicator');
const timeDisplay = (page: Page) => page.locator('.fluid_control_duration .fluid_fluid_control_duration');
const ELAPSED_ONLY = /^00:\d\d$/;
const ELAPSED_AND_TOTAL = /^00:\d\d \/ 0\d:\d\d$/;

const start = async (page: Page, content: 'hls' | 'mp4', ads: { roll: string; vastTag: string; timer?: number }[] = []) => {
    await page.goto(`/ads_live_stream.html?content=${content}&ads=${encodeURIComponent(JSON.stringify(ads))}`);
    if (content === 'hls') {
        await page.waitForFunction(() => (document.querySelector('video') as HTMLVideoElement).readyState >= 1);
    }
    await page.locator('.fluid_initial_play').click();
};

test.describe('live streams and ads', () => {
    let requests: string[];
    let pageErrors: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        test.slow();
        requests = [];
        pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) => {
            requests.push(route.request().url());
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });
    });

    test.afterEach(() => {
        expect(pageErrors).toEqual([]);
    });

    const requestCount = (url: string) => requests.filter((request) => request === url).length;

    test.describe('live HLS content', () => {
        const expectLiveContent = async (page: Page) => {
            await expect(liveIndicator(page)).toHaveCount(1);
            await expect(liveIndicator(page)).toBeVisible();
            await expect(liveIndicator(page)).toHaveText('LIVE');
            await expect(timeDisplay(page)).toHaveText(ELAPSED_ONLY);
        };

        const expectNoLiveIndicatorInAd = async (page: Page) => {
            await waitForPlayback(page, AD_MP4, 1);
            await expect(liveIndicator(page)).toHaveCount(0);
            await expect(timeDisplay(page)).toHaveText(ELAPSED_AND_TOTAL);
        };

        test('should show the LIVE button and no total time', async ({ page }) => {
            await makeLive(page, CONTENT_STREAM, { initial: 4 });
            await start(page, 'hls');

            await waitForPlayback(page, 'blob:', 1);
            await expectLiveContent(page);

            // Only the first 8 seconds existed when the stream was loaded
            await waitForPlayback(page, 'blob:', 9);
            await expectLiveContent(page);
        });

        test('should not show the LIVE button on demand', async ({ page }) => {
            await start(page, 'hls');

            await waitForPlayback(page, 'blob:', 1);
            await expect(liveIndicator(page)).toHaveCount(0);
            await expect(timeDisplay(page)).toHaveText(ELAPSED_AND_TOTAL);
        });

        test('should jump to the newest part when LIVE is clicked, and keep playing', async ({ page }) => {
            await makeLive(page, CONTENT_STREAM, { initial: 8 });
            await start(page, 'hls');

            await waitForPlayback(page, 'blob:', 1);
            expect((await videoState(page)).time).toBeLessThan(8);
            await liveIndicator(page).click();

            // There were 16 seconds when the stream was loaded
            await expect.poll(async () => (await videoState(page)).time, { timeout: 3000 }).toBeGreaterThanOrEqual(16);
            const { time } = await videoState(page);
            await waitForPlayback(page, 'blob:', time + 1.5);
            await expectLiveContent(page);
        });

        test('should hide the LIVE button during a preRoll and show it again after it', async ({ page }) => {
            await makeLive(page, CONTENT_STREAM, { initial: 5 });
            await start(page, 'hls', [{ roll: 'preRoll', vastTag: LINEAR_VAST }]);

            await expectNoLiveIndicatorInAd(page);

            await waitForPlayback(page, 'blob:', 2);
            await expectLiveContent(page);
            expect(requestCount('http://www.example.com/impression')).toBe(1);
            expect(requestCount('http://www.example.com/complete')).toBe(1);
        });

        for (const skip of [false, true]) {
            test(`should continue the live stream after ${skip ? 'a skipped' : 'a'} midRoll`, async ({ page }) => {
                await makeLive(page, CONTENT_STREAM, { initial: 5, window: 5 });
                await start(page, 'hls', [{ roll: 'midRoll', timer: 6, vastTag: LINEAR_VAST }]);

                await waitForPlayback(page, 'blob:', 4);
                await expectLiveContent(page);
                expect(requestCount('http://www.example.com/impression')).toBe(0);

                await expectNoLiveIndicatorInAd(page);
                if (skip) {
                    await skipAd(page);
                }

                // Play well past the segments that are in the playlist when the content comes back
                await waitForPlayback(page, 'blob:');
                const { time } = await videoState(page);
                await waitForPlayback(page, 'blob:', time + 5);
                await expectLiveContent(page);
                expect(requestCount('http://www.example.com/impression')).toBe(1);
                expect(requestCount('http://www.example.com/skip')).toBe(skip ? 1 : 0);
                expect(requestCount('http://www.example.com/complete')).toBe(skip ? 0 : 1);
            });
        }

        test('should keep the LIVE button and keep playing during an overlay ad', async ({ page }) => {
            await makeLive(page, CONTENT_STREAM, { initial: 5 });
            await start(page, 'hls', [{ roll: 'midRoll', timer: 4, vastTag: '/static/vast_nonlinear_e2e.xml' }]);

            const overlay = page.locator('.fluid_nonLinear_ad');
            await expect(overlay).toBeVisible({ timeout: 15000 });
            const { time } = await videoState(page);
            await expectLiveContent(page);
            await waitForPlayback(page, 'blob:', time + 1.5);
            await expect(overlay).toBeVisible();

            await page.locator('.close_button').click();
            await expect(overlay).toHaveCount(0);
            await expectLiveContent(page);
            expect(requestCount('http://www.example.com/nonlinear/impression')).toBe(1);
        });
    });

    // Some browsers play HLS themselves, in the others the player uses hls.js
    for (const engine of ['hls.js', 'native HLS']) {
        test.describe(`live HLS ad with ${engine}`, () => {
            const AD_SRC = engine === 'hls.js' ? 'blob:' : `${AD_STREAM}/master.m3u8`;

            test.beforeEach(async ({ page }) => {
                if (engine === 'hls.js') {
                    await page.addInitScript(() => {
                        const canPlayType = HTMLMediaElement.prototype.canPlayType;
                        HTMLMediaElement.prototype.canPlayType = function (type: string) {
                            return /mpegurl/i.test(type) ? '' : canPlayType.call(this, type);
                        };
                    });
                    return;
                }

                const nativeHls = await page.evaluate(() =>
                    document.createElement('video').canPlayType('application/vnd.apple.mpegurl')
                );
                test.skip(!nativeHls, 'This browser has no native HLS');
            });

            const trackedEvents = () => requests
                .filter((url) => url.startsWith(TRACKING_BASE))
                .map((url) => url.replace(TRACKING_BASE, ''));

            test('should play as a preRoll without a countdown or total time, until it is skipped', async ({ page }) => {
                await makeLive(page, AD_STREAM, { initial: 3 });
                await start(page, 'mp4', [{ roll: 'preRoll', vastTag: LIVE_AD_VAST }]);

                await waitForPlayback(page, AD_SRC, 1);
                await expect(timeDisplay(page)).toHaveText(ELAPSED_ONLY);
                await expect(page.locator('.ad_countdown')).toHaveCount(0);
                if (engine === 'hls.js') {
                    await expect(liveIndicator(page)).toHaveCount(1);
                }

                // Past the 6 seconds that existed when the ad was loaded
                await waitForPlayback(page, AD_SRC, 7);
                await expect(timeDisplay(page)).toHaveText(ELAPSED_ONLY);
                expect([...trackedEvents()].sort()).toEqual(['impression', 'progress-2', 'start']);

                await page.locator('.skip_button .js-skipHref').click();
                await waitForPlayback(page, CONTENT_MP4, 1);
                await expect(liveIndicator(page)).toHaveCount(0);
                await expect(timeDisplay(page)).toHaveText(ELAPSED_AND_TOTAL);
                await expect(page.locator('.skip_button')).toHaveCount(0);
                expect([...trackedEvents()].sort()).toEqual(['impression', 'progress-2', 'skip', 'start']);
            });

            test('should play the content when the live ad ends', async ({ page }) => {
                await makeLive(page, AD_STREAM, { initial: 3, endAfter: 4 });
                await start(page, 'mp4', [{ roll: 'preRoll', vastTag: LIVE_AD_VAST }]);

                await waitForPlayback(page, AD_SRC, 6);
                await waitForPlayback(page, CONTENT_MP4);
                expect((await videoState(page)).time).toBeLessThan(3);
                await waitForPlayback(page, CONTENT_MP4, 2);
                await expect(liveIndicator(page)).toHaveCount(0);
                await expect(timeDisplay(page)).toHaveText(ELAPSED_AND_TOTAL);
                await expect(page.locator('.skip_button')).toHaveCount(0);
                expect(trackedEvents()).not.toContain('skip');
                expect(trackedEvents().filter((name) => name === 'impression')).toHaveLength(1);
            });

            test('should resume the content after a live ad as midRoll', async ({ page }) => {
                await makeLive(page, AD_STREAM, { initial: 3 });
                await start(page, 'mp4', [{ roll: 'midRoll', timer: 4, vastTag: LIVE_AD_VAST }]);

                await waitForPlayback(page, CONTENT_MP4, 2);
                await waitForPlayback(page, AD_SRC, 1);
                await page.locator('.skip_button .js-skipHref').click({ timeout: 10000 });

                // The content goes back 1 to 2 seconds after a midRoll (FP-531)
                await waitForPlayback(page, CONTENT_MP4, 1.9);
                expect((await videoState(page)).time).toBeLessThan(5);
                await waitForPlayback(page, CONTENT_MP4, 6);
                await expect(liveIndicator(page)).toHaveCount(0);
                expect(trackedEvents().filter((name) => name === 'impression')).toHaveLength(1);
            });
        });
    }
});
