import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

// test/static/media/stream/manifest.mpd: 30 seconds, with 360p, 540p and 720p (dash.js quality 0, 1 and 2)
const CONTENT_DURATION = 30;
// test/static/media/ad_stream/manifest.mpd: the second, shorter stream in the quality menu
const SHORT_DURATION = 15;

const videoState = (page: Page) => page.evaluate(() => {
    const video = document.querySelector('video') as HTMLVideoElement;
    return { time: video.currentTime, height: video.videoHeight, duration: Math.round(video.duration), paused: video.paused };
});

/** Collects the quality (representation id) of every video segment requested from the main stream. */
function recordVideoSegments(page: Page): string[] {
    const segments: string[] = [];
    page.on('request', (request) => {
        const match = request.url().match(/\/media\/stream\/seg_([0-2])_\d+\.m4s/);
        if (match) {
            segments.push(match[1]);
        }
    });
    return segments;
}

async function waitForDash(page: Page) {
    await page.waitForFunction(() => {
        const dash = (window as any).instance?.dashInstance();
        return !!dash && dash.isReady() && dash.getBitrateInfoListFor('video').length > 0;
    });
}

async function play(page: Page) {
    await page.locator('.fluid_initial_play').click();
    await waitForVideoToPlay(page.locator('video'));
}

async function expectPlaybackToAdvance(page: Page) {
    const { time } = await videoState(page);
    await expect.poll(async () => (await videoState(page)).time).toBeGreaterThan(time + 0.5);
}

const setQuality = (page: Page, quality: number) => page.evaluate((q) => {
    const dash = (window as any).instance.dashInstance();
    dash.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: false } }, buffer: { fastSwitchEnabled: true } } });
    dash.setQualityFor('video', q);
}, quality);

test.describe('DASH streaming and quality switching', () => {

    test('plays the stream through dash.js and exposes its qualities with dashInstance()', async ({ page }) => {
        await page.goto('/dash_quality.html');
        await waitForDash(page);
        await play(page);
        await expectPlaybackToAdvance(page);

        const stream = await page.evaluate(() => {
            const { instance } = window as any;
            return {
                heights: instance.dashInstance().getBitrateInfoListFor('video').map((info: any) => info.height),
                hls: instance.hlsInstance(),
                src: (document.querySelector('video') as HTMLVideoElement).src,
            };
        });
        expect(stream.heights).toEqual([360, 540, 720]);
        expect(stream.hls).toBeNull();
        // Played through Media Source Extensions, not handed to the browser
        expect(stream.src).toMatch(/^blob:/);
        expect((await videoState(page)).duration).toBe(CONTENT_DURATION);
    });

    test('calls the dash.js module callbacks in order, with the instance the player uses', async ({ page }) => {
        await page.goto('/dash_quality.html');
        await waitForDash(page);

        const calls = await page.evaluate(() => {
            const { dashCallbacks, instance } = window as any;
            return dashCallbacks.map((call: any) => ({
                name: call.name,
                ready: call.ready,
                sameInstance: call.dash && call.dash === instance.dashInstance(),
            }));
        });
        expect(calls).toEqual([
            { name: 'configureDash', ready: undefined, sameInstance: undefined },
            { name: 'onBeforeInitDash', ready: false, sameInstance: true },
            { name: 'onAfterInitDash', ready: true, sameInstance: true },
        ]);
    });

    test('applies the configureDash settings: a fixed bitrate only requests that quality', async ({ page }) => {
        const segments = recordVideoSegments(page);
        await page.goto('/dash_quality.html?fixedBitrate=89');
        await waitForDash(page);
        await play(page);
        await expectPlaybackToAdvance(page);

        await expect.poll(() => segments.length).toBeGreaterThan(3);
        expect(new Set(segments)).toEqual(new Set(['0']));
        expect((await videoState(page)).height).toBe(360);
    });

    test('switches to a higher quality while playing, without restarting the video', async ({ page }) => {
        await page.goto('/dash_quality.html?fixedBitrate=89');
        await waitForDash(page);
        await play(page);
        await expect.poll(async () => (await videoState(page)).height).toBe(360);
        await expectPlaybackToAdvance(page);

        // Only upwards: dash.js replaces buffered segments for a higher quality, but plays them out before a lower one
        for (const [quality, height] of [[1, 540], [2, 720]]) {
            const before = await videoState(page);
            await setQuality(page, quality);
            await expect.poll(async () => (await videoState(page)).height, { timeout: 15000 }).toBe(height);

            const after = await videoState(page);
            expect(after.time).toBeGreaterThanOrEqual(before.time);
            expect(after.paused).toBe(false);
            await expectPlaybackToAdvance(page);
        }
    });

    test('quality menu switches between DASH sources and keeps the playback position', async ({ page }) => {
        await page.goto('/dash_quality.html?sources=menu');
        await waitForDash(page);
        await play(page);
        await expect.poll(async () => (await videoState(page)).time).toBeGreaterThan(2);

        const item = (title: string) => page.locator(`.js-source_${title}`);
        await expect(item('main').locator('.source_button_icon')).toHaveClass(/source_selected/);

        const before = await videoState(page);
        await page.locator('.fluid_control_video_source').click();
        // Position at which the new stream starts playing
        await page.evaluate(() => {
            const video = document.querySelector('video') as HTMLVideoElement;
            video.addEventListener('playing', () => { (window as any).resumedAt = video.currentTime; }, { once: true });
        });
        await item('short').click();

        await expect.poll(async () => (await videoState(page)).duration).toBe(SHORT_DURATION);
        await page.waitForFunction(() => (window as any).resumedAt !== undefined);
        const resumedAt = await page.evaluate(() => (window as any).resumedAt);
        expect(resumedAt).toBeGreaterThanOrEqual(before.time);
        expect(resumedAt).toBeLessThan(before.time + 3);
        await waitForVideoToPlay(page.locator('video'));
        await expectPlaybackToAdvance(page);

        await expect(item('short').locator('.source_button_icon')).toHaveClass(/source_selected/);
        await expect(page.locator('.source_selected')).toHaveCount(1);
        await expect(page.locator('.fluid_video_sources_list')).toBeHidden();
    });

    test('plays the DASH content from the start after a preRoll', async ({ page }) => {
        await page.route('http://www.example.com/**', (route) => route.fulfill({ status: 200, body: '' }));
        await page.goto('/dash_quality.html?preRoll=1');
        await play(page);

        const skipButton = page.locator('.skip_button');
        await expect(skipButton).toBeVisible();
        // dash.js lets go of the video element while the ad plays
        expect(await page.evaluate(() => (window as any).instance.dashInstance())).toBeNull();

        await expect(skipButton).not.toHaveClass(/skip_button_disabled/, { timeout: 10000 });
        await skipButton.locator('a').click();

        await waitForDash(page);
        await expect.poll(async () => (await videoState(page)).duration).toBe(CONTENT_DURATION);
        await waitForVideoToPlay(page.locator('video'));
        expect((await videoState(page)).time).toBeLessThan(3);
        await expectPlaybackToAdvance(page);
    });
});
