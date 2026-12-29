import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime } from './functions/video';

/**
 * vpaidTimeout: how long the player waits for a VPAID creative to answer startAd, pauseAd or resumeAd.
 * After that it drops the ad, so a broken creative can't block the content.
 * The creative (test/static/e2e/vpaid_unresponsive_ad.js) ignores the calls listed in the page URL.
 */
const CONTENT = 'content_60s.mp4';
const VPAID_AD = 'ad_15s.mp4';
const LINEAR_AD = 'ad_5s.mp4';
const TIMEOUT = 1000;

// Extra time for slow machines. TIMEOUT + LATE_MARGIN stays below the default of 3 seconds, to tell the two apart
const LATE_MARGIN = 1500;

type LogEntry = { name: string, at: number };

test.describe('VPAID timeout (vpaidTimeout)', () => {
    let hits: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        hits = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) => {
            hits.push(new URL(route.request().url()).pathname.replace('/vpaid/', ''));
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });

        // Log, inside the page, when each file is loaded and when the ad slot of the creative comes and goes
        await page.addInitScript(() => {
            const log: LogEntry[] = [];
            (window as any).timeoutLog = log;
            const add = (name: string) => log.push({ name, at: performance.now() });

            document.addEventListener('loadedmetadata', (event) => {
                add((event.target as HTMLVideoElement).currentSrc.split('/').pop()!);
            }, true);

            let hasSlot = false;
            new MutationObserver(() => {
                if (hasSlot !== !!document.querySelector('.fluid_vpaid_slot')) {
                    hasSlot = !hasSlot;
                    add(hasSlot ? 'slot added' : 'slot removed');
                }
            }).observe(document, { childList: true, subtree: true });
        });
    });

    const open = async (page: Page, params: Record<string, string | number | object>) => {
        const query = new URLSearchParams();
        for (const [name, value] of Object.entries(params)) {
            query.set(name, typeof value === 'object' ? JSON.stringify(value) : String(value));
        }
        await page.goto(`/ads_vpaid_timeout.html?${query}`);
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
    };

    const getLog = (page: Page): Promise<LogEntry[]> => page.evaluate(() => (window as any).timeoutLog);
    const getCalls = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__vpaidCalls ?? []);
    const slot = (page: Page) => page.locator('.fluid_vpaid_slot');
    const playPause = (page: Page) => page.locator('.fluid_control_playpause');

    /** Wait until the file is playing, past the given time */
    const waitForPlaying = async (page: Page, file: string, time = 0) => {
        await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement, { file, time }) =>
            v.currentSrc.endsWith(file) && !v.paused && v.currentTime > time, { file, time }), { timeout: 15000 }).toBe(true);
    };

    /** How long the ad slot was in the page. The creative is started right after it's added */
    const slotLifetime = async (page: Page) => {
        const log = await getLog(page);
        const times = (name: string) => log.filter((entry) => entry.name === name).map(({ at }) => at);
        expect(times('slot added')).toHaveLength(1);
        expect(times('slot removed')).toHaveLength(1);
        return times('slot removed')[0] - times('slot added')[0];
    };

    for (const { name, params, timeout } of [
        { name: 'a set timeout', params: { vpaidTimeout: TIMEOUT }, timeout: TIMEOUT },
        { name: '3 seconds by default', params: {}, timeout: 3000 },
    ]) {
        test(`should drop an ad that never starts after ${name}, and play the content`, async ({ page }) => {
            await open(page, { ...params, ignore: 'startAd' });
            await expect(slot(page)).toHaveCount(1);
            await waitForPlaying(page, CONTENT, 1);

            const lifetime = await slotLifetime(page);
            expect(lifetime).toBeGreaterThanOrEqual(timeout - 50);
            expect(lifetime).toBeLessThan(timeout + LATE_MARGIN);

            await expect(page.locator('.skip_button')).toHaveCount(0);
            expect((await getCalls(page)).filter((call) => call === 'startAd')).toHaveLength(1);

            // The ad was never shown, so it may not be counted as shown
            expect(hits.filter((hit) => ['impression', 'creativeView', 'start', 'complete'].includes(hit))).toEqual([]);
        });
    }

    test('should play an ad that starts slowly but in time, also past the timeout', async ({ page }) => {
        await open(page, { vpaidTimeout: 2500, startDelay: 1000 });
        await waitForPlaying(page, VPAID_AD, 3);

        await expect(slot(page)).toHaveCount(1);
        expect(hits.sort()).toEqual(['creativeView', 'impression', 'start']);
        expect(await getCalls(page)).toEqual(['startAd']);
    });

    test('should drop an ad that does not answer pauseAd', async ({ page }) => {
        await open(page, { vpaidTimeout: TIMEOUT, ignore: 'pauseAd' });
        await waitForPlaying(page, VPAID_AD, 0.5);
        await playPause(page).click();
        await expect.poll(() => getCalls(page)).toContain('pauseAd');

        // Not straight away: the creative still has time to answer
        await expect(slot(page)).toHaveCount(1);
        await expect(slot(page)).toHaveCount(0);
        await expect.poll(async () => (await getLog(page)).pop()!.name).toBe(CONTENT);
        expect(hits).not.toContain('pause');
        expect(hits).not.toContain('complete');
    });

    test('should drop an ad that does not answer resumeAd, and play the content', async ({ page }) => {
        await open(page, { vpaidTimeout: TIMEOUT, ignore: 'resumeAd' });
        await waitForPlaying(page, VPAID_AD, 0.5);

        // This creative does answer pauseAd, so the ad stays paused for as long as the viewer wants
        await playPause(page).click();
        await expect.poll(() => hits).toContain('pause');
        await page.waitForTimeout(TIMEOUT + 500);
        await expect(slot(page)).toHaveCount(1);

        await playPause(page).click();
        await expect.poll(() => getCalls(page)).toContain('resumeAd');
        await waitForPlaying(page, CONTENT, 1);
        await expect(slot(page)).toHaveCount(0);
        expect(hits).not.toContain('resume');
        expect(hits).not.toContain('complete');
    });

    test('should skip an ad that does not answer skipAd without waiting for the timeout', async ({ page }) => {
        // A timeout that is longer than this test takes
        await open(page, { vpaidTimeout: 60000, ignore: 'skipAd' });
        await waitForPlaying(page, VPAID_AD, 0.5);
        await page.locator('.js-skipHref').click();

        await waitForPlaying(page, CONTENT, 1);
        await expect(slot(page)).toHaveCount(0);
        await expect(page.locator('.skip_button')).toHaveCount(0);
        expect(await getCalls(page)).toContain('skipAd');
    });

    test('should still play the next preRoll when the first one never starts', async ({ page }) => {
        test.slow();
        await open(page, {
            vpaidTimeout: TIMEOUT,
            ignore: 'startAd',
            ads: [{ roll: 'preRoll' }, { roll: 'preRoll', vastTag: '/static/e2e/vast_wrapper_chain_inline.xml' }],
        });
        await waitForPlaying(page, LINEAR_AD);
        await expect(slot(page)).toHaveCount(0);
        await waitForPlaying(page, CONTENT, 1);

        // The content is loaded before the ads, and doesn't come back in between them
        const files = (await getLog(page)).map(({ name }) => name).filter((name) => name.endsWith('.mp4'));
        expect(files.slice(files.indexOf(VPAID_AD))).toEqual([VPAID_AD, LINEAR_AD, CONTENT]);
    });

    test('should continue the content where it was when a midRoll never starts', async ({ page }) => {
        test.slow();
        await open(page, { vpaidTimeout: TIMEOUT, ignore: 'startAd', ads: [{ roll: 'midRoll', timer: 6 }] });
        await expect(slot(page)).toHaveCount(1, { timeout: 15000 });
        await waitForPlaying(page, CONTENT);

        // The content continues 1 to 2 seconds before the midRoll (FP-531), not from the start
        expect(await getVideoCurrentTime(page.locator('video'))).toBeGreaterThanOrEqual(4);
        await waitForPlaying(page, CONTENT, 8);
        await slotLifetime(page); // Added and removed once: the ad isn't tried again
    });
});
