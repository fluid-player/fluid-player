import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, setVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * A midRoll plays at its `timer`: a number of seconds, or a percentage of the content duration.
 * Its VAST is only requested `vastTimeout` (5 seconds by default) before that.
 */
const CONTENT = 'content_60s.mp4';
const AD = 'ad_5s.mp4';
const VAST_LEAD_TIME = 5;

// The player checks its schedule every 800ms, so things can happen up to a second late. The rest is for slow machines
const LATE_MARGIN = 2.5;

type Entry = { type: 'vast' | 'ad'; contentTime: number; id?: string };

test.describe('VAST midRoll scheduling', () => {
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

        // Log, inside the page, at which content time each VAST is requested and each ad is loaded
        await page.addInitScript(({ content, ad }) => {
            const log: Entry[] = [];
            let contentTime = 0;
            (window as any).midRollLog = log;

            const isPlaying = (file: string) => document.querySelector('video')?.currentSrc.includes(file);
            document.addEventListener('timeupdate', () => {
                const video = document.querySelector('video') as HTMLVideoElement;
                if (isPlaying(content) && !video.seeking) {
                    contentTime = video.currentTime;
                }
            }, true);
            document.addEventListener('loadedmetadata', () => {
                if (isPlaying(ad)) {
                    log.push({ type: 'ad', contentTime });
                }
            }, true);

            const open = XMLHttpRequest.prototype.open;
            XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: any[]) {
                const id = String(args[1]).match(/midRoll=(\d+)/)?.[1];
                if (id) {
                    log.push({ type: 'vast', contentTime, id });
                }
                return (open as any).apply(this, args);
            };
        }, { content: CONTENT, ad: AD });
    });

    const getLog = (page: Page): Promise<Entry[]> => page.evaluate(() => (window as any).midRollLog);
    const vastRequests = async (page: Page) => (await getLog(page)).filter(({ type }) => type === 'vast');
    const ads = async (page: Page) => (await getLog(page)).filter(({ type }) => type === 'ad');

    const startContent = async (page: Page, ...timers: string[]) => {
        const query = timers.map((timer) => `timer=${encodeURIComponent(timer)}`).join('&');
        await page.goto(`/ads_mid_roll.html?${query}`);
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
        await waitForVideoToPlay(page.locator('video'));
    };

    const waitForSource = (page: Page, file: string) => expect
        .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentSrc), { timeout: 20000 })
        .toContain(file);

    /** Wait until the content plays past the given time */
    const waitForContentTime = async (page: Page, time: number) => {
        await waitForSource(page, CONTENT);
        await expect.poll(() => getVideoCurrentTime(page.locator('video')), { timeout: 20000 }).toBeGreaterThan(time);
    };

    const expectAround = (actual: number, expected: number) => {
        expect(actual).toBeGreaterThanOrEqual(expected - 0.3); // timeupdate runs every 250ms, so the log can be behind
        expect(actual).toBeLessThan(expected + LATE_MARGIN);
    };

    test('should request the VAST 5 seconds before the timer and play the ad at the timer', async ({ page }) => {
        test.slow();
        await startContent(page, '9');
        await waitForSource(page, AD);

        const log = await getLog(page);
        expect(log.map(({ type }) => type)).toEqual(['vast', 'ad']);
        expectAround(log[0].contentTime, 9 - VAST_LEAD_TIME);
        expectAround(log[1].contentTime, 9);

        // The content continues where it was, 1 to 2 seconds back (FP-531). Starting over would take longer than 3 seconds to get there
        await waitForSource(page, CONTENT);
        await expect
            .poll(() => getVideoCurrentTime(page.locator('video')), { timeout: 3000 })
            .toBeGreaterThanOrEqual(log[1].contentTime - 2.5);
        expect(impressions).toBe(1);
    });

    test('should accept the timer as a percentage of the content duration', async ({ page }) => {
        test.slow();
        // 50% of 60 seconds
        await startContent(page, '50%');
        await setVideoCurrentTime(page.locator('video'), 23);
        await waitForSource(page, AD);

        const log = await getLog(page);
        expect(log.map(({ type }) => type)).toEqual(['vast', 'ad']);
        expectAround(log[0].contentTime, 30 - VAST_LEAD_TIME);
        expectAround(log[1].contentTime, 30);
    });

    test('should play each midRoll once at its own time, also when the viewer seeks back', async ({ page }) => {
        test.slow();
        // Listed out of order on purpose. 3 is within the lead time, so that VAST is requested straight away
        await startContent(page, '12', '3');

        await waitForSource(page, AD);
        await waitForContentTime(page, 4);
        await waitForSource(page, AD);
        await waitForContentTime(page, 13);

        const requests = await vastRequests(page);
        expect(requests.map(({ id }) => id)).toEqual(['2', '1']);
        expectAround(requests[0].contentTime, 0);
        expectAround(requests[1].contentTime, 12 - VAST_LEAD_TIME);

        const played = await ads(page);
        expect(played).toHaveLength(2);
        expectAround(played[0].contentTime, 3);
        expectAround(played[1].contentTime, 12);

        // Watch the start again, past the first midRoll
        await setVideoCurrentTime(page.locator('video'), 1);
        await expect.poll(() => getVideoCurrentTime(page.locator('video'))).toBeLessThan(3);
        await waitForContentTime(page, 5);

        expect(await vastRequests(page)).toHaveLength(2);
        expect(await ads(page)).toHaveLength(2);
        expect(impressions).toBe(2);
    });

    test('should play midRolls with the same timer back to back', async ({ page }) => {
        test.slow();
        await startContent(page, '4', '4');
        await waitForSource(page, AD);
        await waitForContentTime(page, 5);

        const played = await ads(page);
        expect(played).toHaveLength(2);
        // No content in between
        expect(played[1].contentTime).toBe(played[0].contentTime);
        expectAround(played[0].contentTime, 4);
        expect(impressions).toBe(2);
    });

    test('should ignore a midRoll with a timer that never comes, and still play the others', async ({ page }) => {
        test.slow();
        // After the end of the content, and not a valid percentage
        await startContent(page, '100', 'abc%', '3');
        await waitForSource(page, AD);
        await waitForContentTime(page, 4);

        // Play the end of the content, where a wrongly planned midRoll could still show up
        await setVideoCurrentTime(page.locator('video'), 57);
        await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.ended), { timeout: 15000 }).toBe(true);
        await page.waitForTimeout(1500);

        expect((await vastRequests(page)).map(({ id }) => id)).toEqual(['3']);
        expect(await ads(page)).toHaveLength(1);
        expect(impressions).toBe(1);
    });
});
