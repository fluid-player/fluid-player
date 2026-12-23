import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { getVideoCurrentTime, setVideoCurrentTime } from './functions/video';

/**
 * `instance.on(event, callback)` calls back with the browser event and `{ mediaSourceType }`,
 * so a page can tell the events of an ad apart from those of the content.
 */
const CONTENT = 'content_60s.mp4';
const AD = 'ad_5s.mp4';

type LogEntry = { name: string; eventType: string; source: string; currentTime?: number; file: string };

test.describe('event API (instance.on)', () => {
    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) =>
            route.fulfill({ status: 200, contentType: 'text/html', body: '' })
        );
    });

    const start = async (page: Page, query = '') => {
        await page.goto(`/event_api.html${query}`);
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
    };

    const getLog = (page: Page): Promise<LogEntry[]> => page.evaluate(() => (window as any).eventLog);

    /** The given events in order, as "event source" */
    const sequence = async (page: Page, ...names: string[]) =>
        (await getLog(page)).filter(({ name }) => names.includes(name)).map(({ name, source }) => `${name} ${source}`);

    /** Wait until the player reports playback of the given source, past the given time */
    const waitForPlayback = (page: Page, source: string, time = 0) => expect
        .poll(async () => (await getLog(page)).some((entry) =>
            entry.name === 'timeupdate' && entry.source === source && entry.currentTime! > time
        ), { timeout: 20000 })
        .toBe(true);

    /** Every event must have the browser event, and a source that matches the file that was loaded */
    const expectMatchingSources = (log: LogEntry[], roll?: string) => {
        expect(log.filter(({ name, eventType }) => name !== eventType)).toEqual([]);
        expect(log.filter(({ source, file }) => source !== (file === AD ? roll : 'source'))).toEqual([]);
    };

    test('should report the content as "source" when there are no ads', async ({ page }) => {
        await start(page);
        await waitForPlayback(page, 'source', 0.5);

        await setVideoCurrentTime(page.locator('video'), 58);
        await expect.poll(() => sequence(page, 'ended'), { timeout: 15000 }).toEqual(['ended source']);

        expect(await sequence(page, 'play', 'seeked', 'ended')).toEqual(['play source', 'seeked source', 'ended source']);
        expect(await sequence(page, 'playing')).toContain('playing source');
        expectMatchingSources(await getLog(page));
    });

    test('should pass the playback time to timeupdate', async ({ page }) => {
        await start(page);
        await waitForPlayback(page, 'source', 1.5);

        const times = (await getLog(page)).filter(({ name }) => name === 'timeupdate').map(({ currentTime }) => currentTime!);
        expect(times).toEqual([...times].sort((a, b) => a - b));
        expect(times[times.length - 1]).toBeLessThanOrEqual(await getVideoCurrentTime(page.locator('video')));
    });

    test('should report the events of a preRoll as "preRoll", then those of the content as "source"', async ({ page }) => {
        await start(page, '?roll=preRoll');
        await waitForPlayback(page, 'source', 1);

        expect(await sequence(page, 'play', 'ended')).toEqual(['play preRoll', 'ended preRoll', 'play source']);
        expect(await sequence(page, 'playing')).toEqual(expect.arrayContaining(['playing preRoll', 'playing source']));
        expectMatchingSources(await getLog(page), 'preRoll');
    });

    test('should report the events of a midRoll as "midRoll", in between those of the content', async ({ page }) => {
        test.slow();
        await start(page, '?roll=midRoll');
        await waitForPlayback(page, 'midRoll', 1);
        await waitForPlayback(page, 'source', 4.5);

        expect(await sequence(page, 'play', 'ended')).toEqual(['play source', 'play midRoll', 'ended midRoll', 'play source']);
        expectMatchingSources(await getLog(page), 'midRoll');
    });

    test('should report the events of a postRoll as "postRoll"', async ({ page }) => {
        test.slow();
        await start(page, '?roll=postRoll');
        await waitForPlayback(page, 'source', 0.5);
        await setVideoCurrentTime(page.locator('video'), 58);
        await waitForPlayback(page, 'postRoll', 1);

        const adEnded = async () => (await getLog(page)).filter(({ name, file }) => name === 'ended' && file === AD);
        await expect.poll(async () => (await adEnded()).length, { timeout: 15000 }).toBe(1);

        expect(await sequence(page, 'play')).toEqual(['play source', 'play postRoll']);
        // Leaves out the "ended" of the content: with a postRoll the player reports it as "postRoll"
        const log = await getLog(page);
        expectMatchingSources(log.filter(({ name, file }) => !(name === 'ended' && file === CONTENT)), 'postRoll');
    });

    test('should report each ad when two preRolls play back to back', async ({ page }) => {
        test.slow();
        await start(page, '?roll=preRoll&roll=preRoll');
        await waitForPlayback(page, 'source', 1);

        expect(await sequence(page, 'play', 'ended')).toEqual([
            'play preRoll', 'ended preRoll', 'play preRoll', 'ended preRoll', 'play source',
        ]);
        expectMatchingSources(await getLog(page), 'preRoll');
    });

    test('should also report "ended" when the ad is skipped', async ({ page }) => {
        await start(page, '?roll=preRoll');
        await skipAd(page);
        await waitForPlayback(page, 'source', 1);

        // The player sends "ended" itself on a skip, as the file didn't reach its end
        expect(await sequence(page, 'play', 'ended')).toEqual(['play preRoll', 'ended preRoll', 'play source']);
        expectMatchingSources(await getLog(page), 'preRoll');
    });

    test('should report pausing and resuming with the source that is playing', async ({ page }) => {
        const pauseAndResume = async (source: string) => {
            await waitForPlayback(page, source, 0.5);
            const before = (await sequence(page, 'play', 'pause')).length;
            const since = async () => (await sequence(page, 'play', 'pause')).slice(before);

            await page.evaluate(() => (window as any).instance.pause());
            await expect.poll(since).toEqual([`pause ${source}`]);
            await page.evaluate(() => (window as any).instance.play());
            await expect.poll(since).toEqual([`pause ${source}`, `play ${source}`]);
        };

        await start(page, '?roll=preRoll');
        await pauseAndResume('preRoll');
        await skipAd(page);
        await pauseAndResume('source');
    });

    test('should report theatre mode with the source that is playing', async ({ page }) => {
        const toggleTheatre = () => page.evaluate(() =>
            (document.querySelector('.fluid_control_theatre') as HTMLElement).click()
        );

        await start(page, '?roll=preRoll');
        await waitForPlayback(page, 'preRoll', 0.5);
        await toggleTheatre();
        await skipAd(page);
        await waitForPlayback(page, 'source', 0.5);
        await toggleTheatre();

        await expect.poll(() => sequence(page, 'theatreModeOn', 'theatreModeOff'))
            .toEqual(['theatreModeOn preRoll', 'theatreModeOff source']);
    });

    test('should log an error for an unknown event, without breaking the player', async ({ page }) => {
        const errors: string[] = [];
        page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

        await page.goto('/event_api.html');
        await page.evaluate(() => (window as any).instance.on('doesNotExist', () => {}));
        await expect.poll(() => errors).toContain('[FP_ERROR] Event "doesNotExist" is not recognized');

        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
        await waitForPlayback(page, 'source', 0.5);
    });
});
