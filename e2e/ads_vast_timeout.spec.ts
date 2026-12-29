import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * `vastTimeout` is how long an ad server gets to answer a VAST request, 5 seconds by default.
 * After that, the player moves on without the answer.
 */
const AD = '/static/media/ad_5s.mp4';
const CONTENT = '/static/media/content_60s.mp4';
const INLINE = '/static/e2e/vast_wrapper_chain_inline.xml';
const WRAPPER = '/static/e2e/vast_wrapper_chain_middle.xml';

const VAST_TIMEOUT = 1500;
const DEFAULT_VAST_TIMEOUT = 5000;

// Timers of the browser can run slightly early compared to the clock of the test. The upper margin is for slow machines
const EARLY_MARGIN = 100;
const LATE_MARGIN = 1300;

/** Never answer */
const NEVER = -1;

type Ad = { roll?: string; timer?: number; vastTag?: string; fallbackVastTags?: string[] };

test.describe('VAST timeout (vastTimeout)', () => {
    /** Every VAST request, with the moment it was sent */
    let requests: { path: string; sentAt: number }[];
    /** Tracking URLs of the ads, in order */
    let tracked: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        requests = [];
        tracked = [];

        await page.route('**/e2e-track/**', (route) => {
            tracked.push(new URL(route.request().url()).pathname.replace('/e2e-track/', ''));
            return route.fulfill({ status: 200, contentType: 'image/gif', body: '' });
        });

        page.on('request', (request) => {
            const { pathname } = new URL(request.url());
            if (pathname.endsWith('.xml')) {
                requests.push({ path: pathname, sentAt: Date.now() });
            }
        });

        // Log, inside the page, every video that starts playing
        await page.addInitScript(() => {
            const log: string[] = [];
            (window as any).played = log;
            document.addEventListener('play', (event) => {
                log.push(new URL((event.target as HTMLVideoElement).src || (event.target as HTMLVideoElement).currentSrc).pathname);
            }, true);
        });
    });

    /** Let the server answer requests for this VAST after the given time */
    const answerAfter = (page: Page, vast: string, delay: number) => page.route(`**${vast}`, async (route) => {
        if (delay === NEVER) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
        // Fails when the player gave up on the request in the meantime
        await route.continue().catch(() => {});
    });

    const start = async (page: Page, ads: Ad[], vastTimeout: number | null = VAST_TIMEOUT) => {
        const params = new URLSearchParams({ ads: JSON.stringify(ads.map((ad) => ({ roll: 'preRoll', ...ad }))) });
        if (vastTimeout !== null) {
            params.set('vastTimeout', String(vastTimeout));
        }
        await page.goto(`/ads_vast_timeout.html?${params}`);
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
    };

    const getSource = (page: Page) => page.locator('video')
        .evaluate((v: HTMLVideoElement) => v.currentSrc && new URL(v.currentSrc).pathname);

    const expectPlaying = async (page: Page, media: string) => {
        await expect.poll(() => getSource(page), { timeout: 15000 }).toBe(media);
        await waitForVideoToPlay(page.locator('video'));
    };

    const getPlayed = (page: Page) => page.evaluate(() => (window as any).played);
    const getCallbacks = (page: Page) => page.evaluate(() => (window as any).vastCallbacks);

    /** Wait until the player reports that there is no ad, and return when that was */
    const waitForNoVast = async (page: Page): Promise<number> => {
        await page.waitForFunction(() => (window as any).vastCallbacks.includes('noVast'), null, { timeout: 15000 });
        return Date.now();
    };

    const expectDuration = (duration: number, expected: number) => {
        expect(duration).toBeGreaterThanOrEqual(expected - EARLY_MARGIN);
        expect(duration).toBeLessThan(expected + LATE_MARGIN);
    };

    test('should wait until the timeout, and then play the content', async ({ page }) => {
        await answerAfter(page, INLINE, NEVER);
        await start(page, [{}]);

        const gaveUpAt = await waitForNoVast(page);
        expectDuration(gaveUpAt - requests[0].sentAt, VAST_TIMEOUT);
        await expectPlaying(page, CONTENT);
        await expect.poll(() => getVideoCurrentTime(page.locator('video'))).toBeGreaterThan(1);

        // The content started once, after the timeout. The VAST isn't requested again
        expect(await getPlayed(page)).toEqual([CONTENT]);
        expect(requests).toHaveLength(1);
        expect(await getCallbacks(page)).toEqual(['noVast']);
        expect(tracked).toEqual([]);
    });

    test('should wait 5 seconds by default', async ({ page }) => {
        await answerAfter(page, INLINE, NEVER);
        await start(page, [{}], null);

        const gaveUpAt = await waitForNoVast(page);
        expectDuration(gaveUpAt - requests[0].sentAt, DEFAULT_VAST_TIMEOUT);
        await expectPlaying(page, CONTENT);
    });

    test('should play the ad when the ad server is slow but answers in time', async ({ page }) => {
        await answerAfter(page, INLINE, 2000);
        await start(page, [{}], 4000);

        await expectPlaying(page, AD);
        await expectPlaying(page, CONTENT);

        // The content didn't start while the player was waiting
        expect(await getPlayed(page)).toEqual([AD, CONTENT]);
        expect(tracked).toEqual(['inline/impression', 'inline/start', 'inline/complete']);
        expect(await getCallbacks(page)).toEqual(['loaded']);
    });

    test('should ignore an answer that comes after the timeout', async ({ page }) => {
        await answerAfter(page, INLINE, VAST_TIMEOUT + 1000);
        await start(page, [{}]);

        await expectPlaying(page, CONTENT);
        // Play past the moment of the answer
        await expect.poll(() => getVideoCurrentTime(page.locator('video'))).toBeGreaterThan(3);

        expect(await getSource(page)).toBe(CONTENT);
        expect(await getCallbacks(page)).toEqual(['noVast']);
        expect(tracked).toEqual([]);
    });

    test('should play the ad of the fallback tag after the timeout, and give every tag its own time', async ({ page }) => {
        const [first, second] = ['/static/e2e/slow_1.xml', '/static/e2e/slow_2.xml'];
        await answerAfter(page, first, NEVER);
        await answerAfter(page, second, NEVER);
        await start(page, [{ vastTag: first, fallbackVastTags: [second, INLINE] }]);

        await expectPlaying(page, AD);
        expect(requests.map(({ path }) => path)).toEqual([first, second, INLINE]);
        expectDuration(requests[1].sentAt - requests[0].sentAt, VAST_TIMEOUT);
        expectDuration(requests[2].sentAt - requests[1].sentAt, VAST_TIMEOUT);

        await expectPlaying(page, CONTENT);
        expect(tracked).toEqual(['inline/impression', 'inline/start', 'inline/complete']);
        expect(await getCallbacks(page)).toEqual(['loaded']);
    });

    test('should play the content without tracking the wrapper when the ad behind it times out', async ({ page }) => {
        await answerAfter(page, INLINE, NEVER);
        await start(page, [{ vastTag: WRAPPER }]);

        const gaveUpAt = await waitForNoVast(page);
        expect(requests.map(({ path }) => path)).toEqual([WRAPPER, INLINE]);
        expectDuration(gaveUpAt - requests[1].sentAt, VAST_TIMEOUT);

        await expectPlaying(page, CONTENT);
        await expect.poll(() => getVideoCurrentTime(page.locator('video'))).toBeGreaterThan(1);
        expect(tracked).toEqual([]);
        expect(await getCallbacks(page)).toEqual(['noVast']);
    });

    test('should still play the other preRoll when one times out', async ({ page }) => {
        const slow = '/static/e2e/slow_1.xml';
        await answerAfter(page, slow, NEVER);
        await start(page, [{ vastTag: slow }, {}]);

        await expectPlaying(page, AD);
        await expectPlaying(page, CONTENT);
        expect(tracked).toEqual(['inline/impression', 'inline/start', 'inline/complete']);
        expect(await getCallbacks(page)).toEqual(['loaded']);
    });

    test('should not interrupt the content when a midRoll times out', async ({ page }) => {
        await answerAfter(page, INLINE, NEVER);
        // Requested 2 seconds before the timer
        await start(page, [{ roll: 'midRoll', timer: 4 }], 2000);
        await expectPlaying(page, CONTENT);

        // Any interruption: a pause, a jump or another source
        await page.locator('video').evaluate((video) => {
            const log: string[] = [];
            (window as any).interruptions = log;
            ['pause', 'seeking', 'loadstart'].forEach((type) => video.addEventListener(type, () => log.push(type)));
        });

        await expect.poll(() => getVideoCurrentTime(page.locator('video')), { timeout: 15000 }).toBeGreaterThan(7);
        expect(requests).toHaveLength(1);
        expect(await page.evaluate(() => (window as any).interruptions)).toEqual([]);
        expect(tracked).toEqual([]);
    });
});
