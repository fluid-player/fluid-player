import { test, expect, Page } from '@playwright/test';

/**
 * `layoutControls.preload` decides what the browser downloads of the content before the viewer presses play.
 * hls.js doesn't follow it: there, `autoStartLoad: false` keeps the segments back until play. `preload: 'none'` is still
 * needed next to it, because a browser that can play HLS itself can start loading before hls.js takes over.
 */
const VAST = '/static/vast_linear_e2e.xml';
const AD = 'ad_5s.mp4';
const AD_DURATION = 5;
const MP4 = { file: 'content_60s.mp4', duration: 60 };
const STREAM_DURATION = 30;
const SEGMENT = /\.m4s$/;

// Long enough for the page to download the content if it's going to. With `auto`, that starts within a second
const IDLE_TIME = 1500;

type Options = {
    content?: 'mp4' | 'hls' | 'dash';
    layout?: Record<string, unknown>;
    hlsConfig?: Record<string, unknown>;
    adList?: Record<string, unknown>[];
};

test.describe('preload', () => {
    // The names of the requested media and VAST files, in order. A file that is requested in parts is only listed once in a row
    let requests: string[];

    test.beforeEach(async ({ page }) => {
        requests = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) =>
            route.fulfill({ status: 200, contentType: 'text/html', body: '' })
        );
        page.on('request', (request) => {
            const { pathname } = new URL(request.url());
            const file = pathname.split('/').pop() as string;
            if (pathname.startsWith('/static/') && requests[requests.length - 1] !== file) {
                requests.push(file);
            }
        });
    });

    const openPlayer = async (page: Page, { content = 'mp4', ...json }: Options = {}) => {
        const params = new URLSearchParams({ content });
        Object.entries(json).forEach(([key, value]) => params.set(key, JSON.stringify(value)));
        await page.goto(`/preload.html?${params}`);
        await expect(page.locator('.fluid_controls_container')).toBeAttached();
    };

    const pressPlay = (page: Page) => page.locator('.fluid_initial_play').click();

    /** Wait until the media with the given duration (in whole seconds) plays past the given time */
    const waitForPlayback = (page: Page, duration: number, time = 0.5) => page.waitForFunction(([d, t]) => {
        const video = document.querySelector('video') as HTMLVideoElement;
        return Math.round(video.duration) === d && !video.paused && video.currentTime > t;
    }, [duration, time], { timeout: 20000 });

    const currentTime = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);

    /** Wait until the browser has the first second of the content */
    const waitForContentData = (page: Page) => expect.poll(() => page.locator('video').evaluate(
        (v: HTMLVideoElement) => v.paused && v.buffered.length > 0 && v.buffered.start(0) < 0.5 && v.buffered.end(0) > 1
    )).toBe(true);

    const segments = () => requests.filter((file) => SEGMENT.test(file));

    test.describe('MP4', () => {
        test('should download the content before play by default', async ({ page }) => {
            await openPlayer(page);

            await waitForContentData(page);
            await expect(page.locator('video')).toHaveAttribute('preload', 'auto');
            expect(requests).toEqual([MP4.file]);
        });

        test('should load the metadata before play with "metadata"', async ({ page }) => {
            await openPlayer(page, { layout: { preload: 'metadata' } });

            // How much more the browser downloads is up to the browser
            await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.duration)).toBeCloseTo(MP4.duration, 0);
            await expect(page.locator('video')).toHaveAttribute('preload', 'metadata');
        });

        test('should download nothing before play with "none", and start with one click', async ({ page }) => {
            await openPlayer(page, { layout: { preload: 'none' } });
            await page.waitForTimeout(IDLE_TIME);
            expect(requests).toEqual([]);

            await pressPlay(page);
            await waitForPlayback(page, MP4.duration);
            expect(requests).toEqual([MP4.file]);
            // The duration wasn't known before
            await expect(page.locator('.fluid_control_duration')).toHaveText(/ \/ 01:00$/);
        });

        test('should still start on its own with "none" and autoPlay', async ({ page }) => {
            await openPlayer(page, { layout: { preload: 'none', autoPlay: true, mute: true } });
            await waitForPlayback(page, MP4.duration);
        });
    });

    test.describe('MP4 with ads and "none"', () => {
        const layout = { preload: 'none' };

        test('should only download the content after a preRoll', async ({ page }) => {
            await openPlayer(page, { layout, adList: [{ roll: 'preRoll', vastTag: VAST }] });
            await page.waitForTimeout(IDLE_TIME);
            expect(requests).toEqual([]);

            await pressPlay(page);
            await waitForPlayback(page, AD_DURATION, 2);
            expect(requests).toEqual(['vast_linear_e2e.xml', AD]);

            // Without another click
            await waitForPlayback(page, MP4.duration);
            expect(requests).toEqual(['vast_linear_e2e.xml', AD, MP4.file]);
        });

        test('should play the content when the preRoll has no ad', async ({ page }) => {
            await openPlayer(page, { layout, adList: [{ roll: 'preRoll', vastTag: '/static/vast_no_ad.xml' }] });
            await pressPlay(page);

            await waitForPlayback(page, MP4.duration);
            expect(requests).toEqual(['vast_no_ad.xml', MP4.file]);
        });

        test('should show an overlay preRoll on the content', async ({ page }) => {
            await openPlayer(page, { layout, adList: [{ roll: 'preRoll', vastTag: '/static/vast_nonlinear_e2e.xml' }] });
            await pressPlay(page);

            await expect(page.locator('.fluid_nonLinear_ad img')).toBeVisible();
            await waitForPlayback(page, MP4.duration);
        });

        test('should play a midRoll with a percentage, although the duration is only known after play', async ({ page }) => {
            test.slow();
            // 5% of 60 seconds
            await openPlayer(page, { layout, adList: [{ roll: 'midRoll', timer: '5%', vastTag: VAST }] });
            await pressPlay(page);

            await waitForPlayback(page, MP4.duration, 1.5);
            await waitForPlayback(page, AD_DURATION);
            await waitForPlayback(page, MP4.duration, 4);
        });
    });

    test.describe('HLS and DASH', () => {
        for (const content of ['hls', 'dash'] as const) {
            test(`should download ${content.toUpperCase()} segments before play by default`, async ({ page }) => {
                await openPlayer(page, { content });

                await waitForContentData(page);
                expect(segments().length).toBeGreaterThan(0);
            });
        }
    });

    test.describe('HLS with "none" and autoStartLoad: false', () => {
        const options = { content: 'hls', layout: { preload: 'none' }, hlsConfig: { autoStartLoad: false } } as const;

        /** Wait until hls.js has the manifest, then give it time to continue */
        const waitForIdleManifest = async (page: Page) => {
            await page.waitForFunction(() => (window as any).instance.hlsInstance()?.levels?.length === 3);
            await page.waitForTimeout(IDLE_TIME);
        };

        test('should only download the manifest before play, and start with one click', async ({ page }) => {
            await openPlayer(page, options);
            await waitForIdleManifest(page);
            expect(requests).toEqual(['master.m3u8']);

            await pressPlay(page);
            await waitForPlayback(page, STREAM_DURATION);
            expect(segments().length).toBeGreaterThan(0);
        });

        test('should not download segments during a preRoll, and play the content after it', async ({ page }) => {
            await openPlayer(page, { ...options, adList: [{ roll: 'preRoll', vastTag: VAST }] });
            await waitForIdleManifest(page);

            await pressPlay(page);
            await waitForPlayback(page, AD_DURATION, 2);
            expect(requests).toEqual(['master.m3u8', 'vast_linear_e2e.xml', AD]);

            // Without another click, and from the start
            await waitForPlayback(page, STREAM_DURATION, 0);
            expect(await currentTime(page)).toBeLessThan(1.5);
            await waitForPlayback(page, STREAM_DURATION, 2);
            // Each segment once
            expect(new Set(segments()).size).toBe(segments().length);
        });

        test('should continue the content after a midRoll', async ({ page }) => {
            test.slow();
            await openPlayer(page, { ...options, adList: [{ roll: 'midRoll', timer: 3, vastTag: VAST }] });
            await waitForIdleManifest(page);
            await pressPlay(page);

            await waitForPlayback(page, STREAM_DURATION, 1.5);
            await waitForPlayback(page, AD_DURATION);
            await waitForPlayback(page, STREAM_DURATION, 4);
        });

        test('should keep loading after a pause', async ({ page }) => {
            await openPlayer(page, options);
            await waitForIdleManifest(page);
            await pressPlay(page);
            await waitForPlayback(page, STREAM_DURATION);

            await page.evaluate(() => (window as any).instance.pause());
            await page.evaluate(() => (window as any).instance.skipTo(20));
            await page.evaluate(() => (window as any).instance.play());
            await waitForPlayback(page, STREAM_DURATION, 21);
        });
    });
});
