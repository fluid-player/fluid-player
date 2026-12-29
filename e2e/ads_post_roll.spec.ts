import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { getVideoCurrentTime, setVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * A postRoll plays after the content has ended. Its VAST is only requested in the last `vastTimeout` (5) seconds of
 * the content. After the ad, the player goes back to the end of the content and stays there.
 */
const CONTENT = 'content_60s.mp4';
const CONTENT_DURATION = 60;
const AD = 'ad_5s.mp4';
const VAST = '/static/vast_linear_e2e.xml';

type Entry = { type: 'vast' | 'play' | 'ended'; file: string; time: number };

test.describe('VAST postRoll', () => {
    let tracked: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        tracked = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route(/^http:\/\/(www\.example\.com|e2e-track\.test)\//, (route) => {
            tracked.push(new URL(route.request().url()).pathname);
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });

        // Log, inside the page, each VAST request and each start and end of a video, in order
        await page.addInitScript(() => {
            const log: Entry[] = [];
            (window as any).postRollLog = log;
            const add = (type: Entry['type'], file?: string) => {
                const video = document.querySelector('video') as HTMLVideoElement;
                log.push({ type, file: file ?? video.currentSrc.split('/').pop() as string, time: video.currentTime });
            };
            document.addEventListener('play', () => add('play'), true);
            document.addEventListener('ended', (event) => {
                // Firefox sends another `ended` when the player goes back to the end of the content after the ad
                const last = log.filter(({ type }) => type !== 'vast').pop();
                if (last?.type === 'play' && (event.target as HTMLVideoElement).currentSrc.endsWith(last.file)) {
                    add('ended');
                }
            }, true);

            const open = XMLHttpRequest.prototype.open;
            XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: any[]) {
                if (String(args[1]).includes('.xml')) {
                    add('vast', String(args[1]));
                }
                return (open as any).apply(this, args);
            };
        });
    });

    const getLog = (page: Page): Promise<Entry[]> => page.evaluate(() => (window as any).postRollLog);
    const sequence = async (page: Page) => (await getLog(page)).map(({ type, file }) => `${type} ${file}`);
    const count = (path: string) => tracked.filter((item) => item === path).length;

    const startContent = async (page: Page, ...vastTags: string[]) => {
        const ads = vastTags.map((vastTag) => ({ roll: 'postRoll', vastTag }));
        await page.goto(`/ads_post_roll.html?ads=${encodeURIComponent(JSON.stringify(ads))}`);
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
        await waitForVideoToPlay(page.locator('video'));
    };

    const waitForSource = (page: Page, file: string) => expect
        .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentSrc), { timeout: 20000 })
        .toContain(file);

    /** The content is back at its end, paused and without anything of the ad, and stays like that */
    const expectStoppedAtEnd = async (page: Page) => {
        const state = () => page.locator('video').evaluate((v: HTMLVideoElement) => ({
            file: v.currentSrc.split('/').pop(),
            time: Math.round(v.currentTime),
            paused: v.paused,
        }));
        const expected = { file: CONTENT, time: CONTENT_DURATION, paused: true };

        await expect.poll(state, { timeout: 20000 }).toEqual(expected);
        const before = await sequence(page);
        await page.waitForTimeout(1500);
        expect(await state()).toEqual(expected);
        expect(await sequence(page)).toEqual(before);

        await expect(page.locator('.vast_clickthrough_layer, .skip_button, .ad_countdown')).toHaveCount(0);
        await expect(page.locator('.fluid_control_playpause')).toHaveClass(/fluid_button_play/);
    };

    test('should request the VAST in the last 5 seconds, play the ad after the content and then stop', async ({ page }) => {
        test.slow();
        await startContent(page, VAST);
        await setVideoCurrentTime(page.locator('video'), 52);
        await waitForSource(page, AD);
        await expectStoppedAtEnd(page);

        expect(await sequence(page)).toEqual([
            `play ${CONTENT}`, `vast ${VAST}`, `ended ${CONTENT}`, `play ${AD}`, `ended ${AD}`,
        ]);
        const request = (await getLog(page)).find(({ type }) => type === 'vast') as Entry;
        expect(request.time).toBeGreaterThanOrEqual(CONTENT_DURATION - 5);
        // The player checks its schedule every 800ms. The rest is for slow machines
        expect(request.time).toBeLessThan(CONTENT_DURATION - 5 + 2.5);

        const events = ['/impression', '/start', '/firstQuartile', '/midpoint', '/thirdQuartile', '/complete'];
        expect(tracked.filter((path) => events.includes(path))).toEqual(events);
    });

    test('should stay at the end of the content when the ad is skipped', async ({ page }) => {
        test.slow();
        await startContent(page, VAST);
        await setVideoCurrentTime(page.locator('video'), 55);
        await waitForSource(page, AD);
        await skipAd(page);
        await expectStoppedAtEnd(page);

        expect(count('/skip')).toBe(1);
        expect(count('/complete')).toBe(0);
    });

    test('should play two postRolls back to back', async ({ page }) => {
        test.slow();
        await startContent(page, `${VAST}?ad=1`, `${VAST}?ad=2`);
        await setVideoCurrentTime(page.locator('video'), 55);
        await waitForSource(page, AD);
        await waitForSource(page, CONTENT);
        await expectStoppedAtEnd(page);

        expect((await sequence(page)).filter((entry) => !entry.startsWith('vast'))).toEqual([
            `play ${CONTENT}`, `ended ${CONTENT}`, `play ${AD}`, `ended ${AD}`, `play ${AD}`, `ended ${AD}`,
        ]);
        expect(count('/impression')).toBe(2);
        expect(count('/complete')).toBe(2);
    });

    test('should play every ad of a pod', async ({ page }) => {
        test.slow();
        await startContent(page, '/static/e2e/vast_ad_pod_linear.xml');
        await setVideoCurrentTime(page.locator('video'), 55);
        await waitForSource(page, 'ad_pod_2of3.mp4');
        await expectStoppedAtEnd(page);

        expect(tracked).toEqual(['/impression/pod1', '/complete/pod1', '/impression/pod2', '/complete/pod2']);
    });

    for (const { name, vastTag } of [
        { name: 'has no ad', vastTag: '/static/vast_no_ad.xml' },
        { name: 'does not exist', vastTag: '/static/e2e/does_not_exist.xml' },
    ]) {
        test(`should just end the content when the VAST ${name}`, async ({ page }) => {
            test.slow();
            await startContent(page, vastTag);
            await setVideoCurrentTime(page.locator('video'), 55);
            await expect.poll(() => sequence(page), { timeout: 20000 }).toContain(`ended ${CONTENT}`);
            await expectStoppedAtEnd(page);

            expect(await sequence(page)).toEqual([`play ${CONTENT}`, `vast ${vastTag}`, `ended ${CONTENT}`]);
        });
    }

    test('should still play the second postRoll when the first one has no ad', async ({ page }) => {
        test.slow();
        await startContent(page, '/static/vast_no_ad.xml', VAST);
        await setVideoCurrentTime(page.locator('video'), 55);
        await waitForSource(page, AD);
        await expectStoppedAtEnd(page);

        expect(count('/impression')).toBe(1);
        expect(count('/complete')).toBe(1);
    });

    test('should request and play the ad once when the viewer seeks back after it was loaded', async ({ page }) => {
        test.slow();
        await startContent(page, VAST);
        const video = page.locator('video');
        await setVideoCurrentTime(video, 55);
        await expect.poll(() => sequence(page), { timeout: 10000 }).toContain(`vast ${VAST}`);

        // Back to before the moment the VAST is requested, and play that part again
        await setVideoCurrentTime(video, 53);
        await expect.poll(() => getVideoCurrentTime(video)).toBeLessThan(55);
        await waitForSource(page, AD);
        await expectStoppedAtEnd(page);

        expect(await sequence(page)).toEqual([
            `play ${CONTENT}`, `vast ${VAST}`, `ended ${CONTENT}`, `play ${AD}`, `ended ${AD}`,
        ]);
        expect(count('/impression')).toBe(1);
    });

    test('should play the content again from the start on replay, without repeating the ad', async ({ page }) => {
        test.slow();
        await startContent(page, VAST);
        const video = page.locator('video');
        await setVideoCurrentTime(video, 55);
        await waitForSource(page, AD);
        await skipAd(page);
        await expectStoppedAtEnd(page);

        await page.locator('.fluid_control_playpause').click();
        await waitForVideoToPlay(video);
        await expect.poll(() => getVideoCurrentTime(video)).toBeLessThan(5);
        await expect.poll(() => getVideoCurrentTime(video)).toBeGreaterThan(1);

        const contentEnds = async () => (await sequence(page)).filter((entry) => entry === `ended ${CONTENT}`).length;
        await setVideoCurrentTime(video, 56);
        await expect.poll(contentEnds, { timeout: 20000 }).toBe(2);
        await expectStoppedAtEnd(page);

        const log = await sequence(page);
        expect(log.filter((entry) => entry === `vast ${VAST}`)).toHaveLength(1);
        expect(log.filter((entry) => entry === `play ${AD}`)).toHaveLength(1);
        expect(count('/impression')).toBe(1);
    });
});
