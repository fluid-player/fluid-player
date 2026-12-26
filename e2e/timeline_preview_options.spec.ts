import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';
import { skipAd } from './functions/ads';

/**
 * The ways to configure the timeline thumbnails, and how they behave around ads.
 * The default setup (a VTT file with a sprite) is covered in timeline_preview.spec.ts.
 */
const CONTENT = 'content_60s.mp4';
const AD = 'ad_5s.mp4';
const TIMELINE = '/static/media/timeline';
const SPRITE_VTT = { type: 'VTT', file: `${TIMELINE}/sprite.vtt` };
const LINEAR_AD = '/static/vast_linear_e2e.xml';
// Only exists in the tests: its content is set with serveVtt
const TEST_VTT = `${TIMELINE}/test.vtt`;

type PageOptions = { preview: object; ads?: object[]; src?: string; type?: string };

const video = (page: Page) => page.locator('video');
const thumbnail = (page: Page) => page.locator('.fluid_timeline_preview_container');
const progressBar = (page: Page) => page.locator('.fluid_controls_progress_container');
const currentFile = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.currentSrc.split('/').pop());

async function openPlayer(page: Page, options: PageOptions, waitForThumbnails = true) {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(options)) {
        params.set(name, typeof value === 'string' ? value : JSON.stringify(value));
    }
    await page.goto(`/timeline_preview_options.html?${params}`);
    await page.waitForFunction(() => document.querySelector('video')!.duration > 0);
    if (waitForThumbnails) {
        await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.timelinePreviewData.length > 0);
    }
}

async function serveVtt(page: Page, cues: string) {
    await page.route(`**${TEST_VTT}`, (route) => route.fulfill({ contentType: 'text/vtt', body: `WEBVTT\n\n${cues}\n` }));
}

/** Moves the mouse to a time on the progress bar, and returns the x position of the mouse */
async function hoverAtTime(page: Page, second: number) {
    const box = (await progressBar(page).boundingBox())!;
    const duration = await video(page).evaluate((v: HTMLVideoElement) => v.duration);
    const x = box.x + box.width * (second / duration);
    await page.mouse.move(x, box.y + box.height / 2);
    return x;
}

async function moveMouseAway(page: Page) {
    const box = (await video(page).boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 80);
}

async function expectImage(page: Page, path: string, position = '0px 0px') {
    await expect(thumbnail(page)).toBeVisible();
    await expect(thumbnail(page)).toHaveCSS('background-image', `url("${new URL(page.url()).origin}${path}")`);
    await expect(thumbnail(page)).toHaveCSS('background-position', position);
}

async function start(page: Page) {
    await page.locator('.fluid_initial_play').click();
}

async function expectPlaying(page: Page, file: string) {
    await expect.poll(() => currentFile(page), { timeout: 15000 }).toBe(file);
    await waitForVideoToPlay(video(page));
}

test.describe('timeline thumbnail options', () => {
    let pageErrors: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(String(error)));

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) => route.fulfill({ status: 200, body: '' }));
    });

    test.describe('sources', () => {
        test('static: should show the frames from the options', async ({ page }) => {
            const sprite = `${TIMELINE}/sprite.jpg`;
            await openPlayer(page, {
                preview: {
                    type: 'static',
                    frames: [
                        { startTime: 0, endTime: 20, image: sprite, x: 0, y: 0, w: 160, h: 90 },
                        { startTime: 20, endTime: 40, image: sprite, x: 320, y: 90, w: 160, h: 90 },
                        { startTime: 40, endTime: 60, image: `${TIMELINE}/thumb_30.jpg`, x: 0, y: 0, w: 120, h: 60 },
                    ],
                },
            });

            await hoverAtTime(page, 10);
            await expectImage(page, sprite);
            await hoverAtTime(page, 30);
            await expectImage(page, sprite, '-320px -90px');
            await expect(thumbnail(page)).toHaveCSS('width', '160px');

            await hoverAtTime(page, 50);
            await expectImage(page, `${TIMELINE}/thumb_30.jpg`);
            await expect(thumbnail(page)).toHaveCSS('width', '120px');
            await expect(thumbnail(page)).toHaveCSS('height', '60px');
        });

        test('VTT: should fit a separate image for each time into the thumbnail', async ({ page }) => {
            await openPlayer(page, { preview: { type: 'VTT', file: `${TIMELINE}/thumbs.vtt` } });

            await hoverAtTime(page, 5);
            await expectImage(page, `${TIMELINE}/thumb_03.jpg`);
            await expect(thumbnail(page)).toHaveCSS('background-size', 'contain');
            await hoverAtTime(page, 59);
            await expectImage(page, `${TIMELINE}/thumb_30.jpg`);
        });

        test('VTT: should show no thumbnail for a time without a cue', async ({ page }) => {
            await serveVtt(page, [
                `00:10.000 --> 00:20.000\n${TIMELINE}/thumb_01.jpg`,
                `00:40.000 --> 00:50.000\n${TIMELINE}/thumb_02.jpg`,
            ].join('\n\n'));
            await openPlayer(page, { preview: { type: 'VTT', file: TEST_VTT } });

            await hoverAtTime(page, 15);
            await expectImage(page, `${TIMELINE}/thumb_01.jpg`);
            await hoverAtTime(page, 30);
            await expect(thumbnail(page)).toBeHidden();
            await hoverAtTime(page, 45);
            await expectImage(page, `${TIMELINE}/thumb_02.jpg`);
        });

        test('spriteRelativePath: should look for the image next to the VTT file', async ({ page }) => {
            await serveVtt(page, '00:00.000 --> 01:00.000\nsprite.jpg#xywh=160,90,160,90');
            await openPlayer(page, { preview: { type: 'VTT', file: TEST_VTT, spriteRelativePath: true } });

            const image = page.waitForResponse((response) => response.url().endsWith('/sprite.jpg'));
            await hoverAtTime(page, 30);
            await expectImage(page, `${TIMELINE}/sprite.jpg`, '-160px -90px');
            expect((await image).ok()).toBe(true);
        });

        test('sprite: should replace the image of the VTT file, but keep its coordinates', async ({ page }) => {
            await serveVtt(page, '00:00.000 --> 01:00.000\nother.jpg#xywh=160,90,160,90');
            await openPlayer(page, {
                preview: { type: 'VTT', file: TEST_VTT, sprite: `${TIMELINE}/sprite.jpg`, spriteRelativePath: true },
            });

            await hoverAtTime(page, 30);
            await expectImage(page, `${TIMELINE}/sprite.jpg`, '-160px -90px');
        });

        for (const [name, src, type] of [
            ['HLS', '/static/media/stream/master.m3u8', 'application/x-mpegURL'],
            ['DASH', '/static/media/stream/manifest.mpd', 'application/dash+xml'],
        ]) {
            test(`should show the thumbnails on ${name} content`, async ({ page }) => {
                await openPlayer(page, { preview: SPRITE_VTT, src, type });
                await start(page);
                await waitForVideoToPlay(video(page));
                await hoverAtTime(page, 21);
                await expectImage(page, `${TIMELINE}/sprite.jpg`, '-640px -90px');
            });
        }
    });

    test.describe('VTT file that cannot be used', () => {
        const responses = {
            'is missing': { status: 404, body: 'Not found' },
            'is empty': { status: 200, body: '' },
            'has no cues': { status: 200, body: 'WEBVTT\n' },
        };
        for (const [name, response] of Object.entries(responses)) {
            test(`should play and seek without thumbnails when the file ${name}`, async ({ page }) => {
                await page.route(`**${TEST_VTT}`, (route) => route.fulfill({ contentType: 'text/vtt', ...response }));
                const loaded = page.waitForResponse(`**${TEST_VTT}`);
                await openPlayer(page, { preview: { type: 'VTT', file: TEST_VTT } }, false);
                await (await loaded).finished();

                await start(page);
                await expectPlaying(page, CONTENT);
                await hoverAtTime(page, 30);
                await expect(thumbnail(page)).toBeHidden();

                await page.mouse.down();
                await page.mouse.up();
                await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(29);
                expect(pageErrors).toEqual([]);
            });
        }
    });

    test.describe('with ads', () => {
        test('should show no thumbnails during a preRoll, and those of the content after it', async ({ page }) => {
            await openPlayer(page, { preview: SPRITE_VTT, ads: [{ roll: 'preRoll', vastTag: LINEAR_AD }] });
            await start(page);
            await expectPlaying(page, AD);

            await hoverAtTime(page, 1);
            await hoverAtTime(page, 3);
            await expect(thumbnail(page)).toBeHidden();

            await skipAd(page);
            await expectPlaying(page, CONTENT);
            // 21 s is past the end of the ad, so this also checks that the length of the content is used again
            await hoverAtTime(page, 21);
            await expectImage(page, `${TIMELINE}/sprite.jpg`, '-640px -90px');
        });

        test('should hide an open thumbnail when the mouse moves during a midRoll', async ({ page }) => {
            await openPlayer(page, { preview: SPRITE_VTT, ads: [{ roll: 'midRoll', timer: 4, vastTag: LINEAR_AD }] });
            await start(page);
            await expectPlaying(page, CONTENT);
            await hoverAtTime(page, 11);
            await expectImage(page, `${TIMELINE}/sprite.jpg`, '-800px 0px');

            await expectPlaying(page, AD);
            await hoverAtTime(page, 2);
            await expect(thumbnail(page)).toBeHidden();

            await skipAd(page);
            await expectPlaying(page, CONTENT);
            await hoverAtTime(page, 11);
            await expectImage(page, `${TIMELINE}/sprite.jpg`, '-800px 0px');
        });

        test('should show the thumbnails while an overlay ad is on screen', async ({ page }) => {
            await openPlayer(page, {
                preview: SPRITE_VTT,
                ads: [{ roll: 'preRoll', vastTag: '/static/vast_nonlinear_e2e.xml' }],
            });
            await start(page);
            await expect(page.locator('.fluid_nonLinear_ad')).toBeVisible();

            await hoverAtTime(page, 11);
            await expectImage(page, `${TIMELINE}/sprite.jpg`, '-800px 0px');
            await expect(page.locator('.fluid_nonLinear_ad')).toBeVisible();
        });
    });

    test('should follow the mouse in fullscreen', async ({ page }) => {
        await openPlayer(page, { preview: SPRITE_VTT });
        await start(page);
        await expectPlaying(page, CONTENT);
        const width = (await progressBar(page).boundingBox())!.width;
        await page.locator('.fluid_control_fullscreen').click();
        await expect.poll(async () => (await progressBar(page).boundingBox())!.width).toBeGreaterThan(width);

        const x = await hoverAtTime(page, 21);
        await expectImage(page, `${TIMELINE}/sprite.jpg`, '-640px -90px');
        const box = (await thumbnail(page).boundingBox())!;
        expect(Math.abs(box.x + box.width / 2 - x)).toBeLessThanOrEqual(2);
    });

    test('should jump to the time of the thumbnail that is clicked', async ({ page }) => {
        await openPlayer(page, { preview: SPRITE_VTT });
        await start(page);
        await expectPlaying(page, CONTENT);
        await hoverAtTime(page, 21);
        await expectImage(page, `${TIMELINE}/sprite.jpg`, '-640px -90px');

        await page.mouse.down();
        await page.mouse.up();
        // The thumbnail is for 20 to 22 seconds, and the video keeps playing
        await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThanOrEqual(20);
        expect(await getVideoCurrentTime(video(page))).toBeLessThan(24);
        await moveMouseAway(page);
        await expect(thumbnail(page)).toBeHidden();
    });

    test.describe('on a phone', () => {
        test.use({
            hasTouch: true,
            userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
        });

        test('should show the thumbnail while a finger drags over the bar, and hide it after', async ({ page }) => {
            await openPlayer(page, { preview: SPRITE_VTT });
            await start(page);
            await expectPlaying(page, CONTENT);

            // Playwright can't drag a finger, so send the events that the browser would.
            // The first one also brings back the control bar, which is hidden while the video plays.
            const touch = (type: string, second: number) => progressBar(page).evaluate((bar, { type, second }) => {
                const { left, top, width } = bar.getBoundingClientRect();
                const point = { clientX: left + width * (second / document.querySelector('video')!.duration), clientY: top + 2 };
                const touches = type === 'touchend' ? [] : [point];
                const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches });
                bar.querySelector('.fluid_controls_ad_markers_holder')!.dispatchEvent(event);
            }, { type, second });

            await touch('touchstart', 5);
            await touch('touchmove', 11);
            await expectImage(page, `${TIMELINE}/sprite.jpg`, '-800px 0px');
            await touch('touchmove', 21);
            await expectImage(page, `${TIMELINE}/sprite.jpg`, '-640px -90px');
            await touch('touchend', 21);
            await expect(thumbnail(page)).toBeHidden();
            await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThanOrEqual(20);
        });
    });
});
