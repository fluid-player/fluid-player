import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, getVideoDuration, setVideoCurrentTime, waitForVideoToPlay } from './functions/video';
import { skipAd } from './functions/ads';

/**
 * What the viewer sees before the video is started: the poster image, the title and the big play button.
 * The poster is an element on top of the video, so the player has to remove it itself.
 */
const POSTER = '/static/media/poster.jpg';
const CONTENT = 'content_60s.mp4';
const AD = 'ad_5s.mp4';
const PRE_ROLL = { roll: 'preRoll', vastTag: '/static/vast_linear_e2e.xml' };

type PageOptions = { layout?: object; ads?: object[]; src?: string; type?: string };

const video = (page: Page) => page.locator('video');
const wrapper = (page: Page) => page.locator('#fluid_video_wrapper_fluid-player-e2e-case');
const poster = (page: Page) => page.locator('.fluid_pseudo_poster');
const bigButton = (page: Page) => page.locator('.fluid_initial_play');
const controlButton = (page: Page) => page.locator('.fluid_control_playpause');
const currentFile = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.currentSrc.split('/').pop());

async function openPlayer(page: Page, options: PageOptions = {}) {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(options)) {
        params.set(name, typeof value === 'string' ? value : JSON.stringify(value));
    }
    await page.goto(`/start_screen.html?${params}`);
    await page.waitForFunction(() => document.querySelector('video')!.readyState >= 1);
}

async function expectContentPlaying(page: Page) {
    await expect.poll(() => currentFile(page)).toBe(CONTENT);
    await waitForVideoToPlay(video(page));
    const time = await getVideoCurrentTime(video(page));
    await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(time);
}

/** Remembers if the poster was ever added again */
async function watchPoster(page: Page) {
    await page.evaluate(() => {
        (window as any).posterAdded = 0;
        new MutationObserver((mutations) => mutations.forEach(({ addedNodes }) => addedNodes.forEach((node) => {
            if (node instanceof Element && node.matches('.fluid_pseudo_poster')) {
                (window as any).posterAdded++;
            }
        }))).observe(document.body, { childList: true, subtree: true });
    });
}

test.describe('start screen', () => {
    let tracked: string[];

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        tracked = [];

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route('http://www.example.com/**', (route) => {
            tracked.push(new URL(route.request().url()).pathname);
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });
    });

    test('should cover the whole video with the poster, with the title and play button on top', async ({ page }) => {
        const image = page.waitForResponse((response) => new URL(response.url()).pathname === POSTER);
        await openPlayer(page, { layout: { title: 'My video', primaryColor: '#ff0000' } });
        expect((await image).ok()).toBe(true);

        await expect(poster(page)).toBeVisible();
        await expect(poster(page)).toHaveCSS('background-image', new RegExp(`${POSTER}"\\)$`));
        await expect(poster(page)).toHaveCSS('background-size', 'contain');
        await expect(poster(page)).toHaveCSS('background-color', 'rgb(0, 0, 0)');
        expect(await poster(page).boundingBox()).toEqual(await wrapper(page).boundingBox());

        await expect(page.locator('.fp_title')).toHaveText('My video');
        await expect(bigButton(page)).toBeVisible();
        await expect(bigButton(page)).toHaveCSS('background-color', 'rgb(255, 0, 0)');

        // Compare the stacking order: the first element in the list is the one on top
        const isAbovePoster = (selector: string) => page.evaluate((target) => {
            const element = document.querySelector(target)!;
            const posterElement = document.querySelector<HTMLElement>('.fluid_pseudo_poster')!;
            const { left, top, width, height } = element.getBoundingClientRect();
            // The poster lets clicks through, which also hides it from elementsFromPoint
            posterElement.style.pointerEvents = 'auto';
            const stack = document.elementsFromPoint(left + width / 2, top + height / 2);
            posterElement.style.pointerEvents = '';
            const index = stack.findIndex((item) => element.contains(item));
            return index !== -1 && index < stack.indexOf(posterElement);
        }, selector);
        for (const selector of ['.fp_title', '.fluid_initial_play', '.fluid_control_playpause']) {
            expect(await isAbovePoster(selector), selector).toBe(true);
        }

        expect(await video(page).evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    });

    for (const size of ['auto', 'cover']) {
        test(`posterImageSize: should support ${size}`, async ({ page }) => {
            await openPlayer(page, { layout: { posterImageSize: size } });
            await expect(poster(page)).toBeVisible();
            await expect(poster(page)).toHaveCSS('background-size', size);
        });
    }

    test('posterImageSize: should show no poster for an unknown value, and still play', async ({ page }) => {
        await openPlayer(page, { layout: { posterImageSize: 'stretch' } });
        await expect(bigButton(page)).toBeVisible();
        await expect(poster(page)).toHaveCount(0);
        await bigButton(page).click();
        await expectContentPlaying(page);
    });

    const waysToStart: Record<string, (page: Page) => Promise<unknown>> = {
        'the big play button': (page) => bigButton(page).click(),
        'the play button in the control bar': (page) => controlButton(page).click(),
        'a click on the poster': (page) => wrapper(page).click({ position: { x: 40, y: 80 } }),
        'instance.play()': (page) => page.evaluate(() => (window as any).instance.play()),
        'play() of the video element': (page) => video(page).evaluate((v: HTMLVideoElement) => v.play()),
    };
    for (const [name, start] of Object.entries(waysToStart)) {
        test(`should remove the poster and play the video after ${name}`, async ({ page }) => {
            await openPlayer(page);
            await expect(poster(page)).toBeVisible();

            await start(page);
            await expect(poster(page)).toHaveCount(0);
            await expectContentPlaying(page);
            await expect(bigButton(page)).toBeHidden();
            await expect(controlButton(page)).toHaveClass(/fluid_button_pause/);
        });
    }

    test('should not bring the poster back when the video is paused or has ended', async ({ page }) => {
        await openPlayer(page);
        await watchPoster(page);
        await bigButton(page).click();
        await expectContentPlaying(page);

        await controlButton(page).click();
        await expect(controlButton(page)).toHaveClass(/fluid_button_play/);
        await expect(poster(page)).toHaveCount(0);

        await controlButton(page).click();
        await setVideoCurrentTime(video(page), (await getVideoDuration(video(page))) - 0.5);
        await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.ended)).toBe(true);
        expect(await page.evaluate(() => (window as any).posterAdded)).toBe(0);
    });

    test('should keep the poster until the viewer starts, also after seeking', async ({ page }) => {
        await openPlayer(page);
        await page.evaluate(() => (window as any).instance.skipTo(20));
        await expect.poll(() => getVideoCurrentTime(video(page))).toBe(20);
        await expect(poster(page)).toBeVisible();

        await bigButton(page).click();
        await expect(poster(page)).toHaveCount(0);
        await expectContentPlaying(page);
        expect(await getVideoCurrentTime(video(page))).toBeGreaterThan(20);
    });

    test('autoPlay: should start without the poster', async ({ page }) => {
        await openPlayer(page, { layout: { autoPlay: true, mute: true } });
        await expect(poster(page)).toHaveCount(0);
        await expectContentPlaying(page);
        await expect(bigButton(page)).toBeHidden();
    });

    test('autoPlay: should keep the poster and play button when the browser blocks it', async ({ page }) => {
        // Same answer as a browser that waits for a click. Only for the first call, which is the one of autoPlay
        await page.addInitScript(() => {
            const play = HTMLMediaElement.prototype.play;
            HTMLMediaElement.prototype.play = function () {
                if ((window as any).autoplayBlocked) {
                    return play.call(this);
                }
                (window as any).autoplayBlocked = true;
                return Promise.reject(new DOMException('Blocked by the test', 'NotAllowedError'));
            };
        });
        await openPlayer(page, { layout: { autoPlay: true } });
        expect(await page.evaluate(() => (window as any).autoplayBlocked)).toBe(true);
        await expect(poster(page)).toBeVisible();
        await expect(bigButton(page)).toBeVisible();

        await bigButton(page).click();
        await expect(poster(page)).toHaveCount(0);
        await expectContentPlaying(page);
    });

    test('playButtonShowing: false should hide the big play button and keep the control bar on screen', async ({ page }) => {
        await openPlayer(page, { layout: { playButtonShowing: false, controlBar: { autoHide: true, autoHideTimeout: 1 } } });
        await expect(page.locator('.fluid_initial_play_button_container')).toHaveCSS('opacity', '0');
        await expect(page.locator('.fluid_controls_container')).toHaveClass(/initial_controls_show/);
        await expect(page.locator('.fluid_controls_container')).toHaveCSS('opacity', '1');

        await wrapper(page).click();
        await expect(poster(page)).toHaveCount(0);
        await expectContentPlaying(page);
        await expect(page.locator('.fluid_controls_container')).not.toHaveClass(/initial_controls_show/);
    });

    for (const [name, src, type] of [
        ['HLS', '/static/media/stream/master.m3u8', 'application/x-mpegURL'],
        ['DASH', '/static/media/stream/manifest.mpd', 'application/dash+xml'],
    ]) {
        test(`${name}: should show the poster until the stream is started`, async ({ page }) => {
            await openPlayer(page, { src, type });
            await expect(poster(page)).toBeVisible();

            await bigButton(page).click();
            await expect(poster(page)).toHaveCount(0);
            await expect.poll(() => getVideoCurrentTime(video(page)), { timeout: 15000 }).toBeGreaterThan(0.5);
        });
    }

    test('should request the preRoll at the start, and not show the poster between the ad and the content', async ({ page }) => {
        const vastRequests: string[] = [];
        page.on('request', (request) => {
            if (new URL(request.url()).pathname === PRE_ROLL.vastTag) {
                vastRequests.push(request.url());
            }
        });
        await openPlayer(page, { ads: [PRE_ROLL] });
        await watchPoster(page);
        await expect(poster(page)).toBeVisible();
        await page.waitForTimeout(1000); // A request that is wrongly made on page load needs a moment
        expect(vastRequests).toHaveLength(0);

        await bigButton(page).click();
        await expect(poster(page)).toHaveCount(0);
        await expect.poll(() => currentFile(page)).toBe(AD);
        await waitForVideoToPlay(video(page));
        await expect(bigButton(page)).toBeHidden();
        await skipAd(page);

        await expectContentPlaying(page);
        expect(await page.evaluate(() => (window as any).posterAdded)).toBe(0);
        expect(vastRequests).toHaveLength(1);
        expect(tracked.filter((path) => path === '/impression')).toHaveLength(1);
    });

    test('should remove the poster and start the content when the preRoll has no ad', async ({ page }) => {
        await openPlayer(page, { ads: [{ ...PRE_ROLL, vastTag: '/static/vast_no_ad.xml' }] });
        await expect(poster(page)).toBeVisible();
        await bigButton(page).click();
        await expect(poster(page)).toHaveCount(0);
        await expectContentPlaying(page);
        expect(tracked).toEqual([]);
    });

    test('should not cover an overlay ad that opens at the start', async ({ page }) => {
        await openPlayer(page, { ads: [{ roll: 'preRoll', vastTag: '/static/vast_nonlinear_e2e.xml' }] });
        await bigButton(page).click();
        await expect(page.locator('.fluid_nonLinear_ad')).toBeVisible();
        await expect(poster(page)).toHaveCount(0);
        await expectContentPlaying(page);
    });

    for (const enabled of [true, false]) {
        test(`playPauseAnimation: ${enabled} should ${enabled ? '' : 'not '}flash an icon when pausing and playing`, async ({ page }) => {
            await openPlayer(page, { layout: { playPauseAnimation: enabled } });
            await controlButton(page).click();
            await expectContentPlaying(page);
            await expect(page.locator('.transform-active')).toHaveCount(0);

            // Log every flash with the icon it shows, because it only lasts 0.8 seconds
            await page.evaluate(() => {
                const icons: string[] = [];
                (window as any).flashedIcons = icons;
                const button = document.querySelector('.fluid_initial_play')!;
                new MutationObserver(() => {
                    if (button.classList.contains('transform-active')) {
                        icons.push(button.firstElementChild!.className);
                    }
                }).observe(button, { attributes: true, attributeFilter: ['class'] });
            });
            const flashedIcons = () => page.evaluate(() => (window as any).flashedIcons);

            await controlButton(page).click();
            await page.waitForTimeout(1000); // Longer than the animation
            expect(await flashedIcons()).toEqual(enabled ? ['fluid_initial_pause_button'] : []);
            await expect(bigButton(page)).toBeHidden();

            await controlButton(page).click();
            await page.waitForTimeout(1000);
            expect(await flashedIcons()).toEqual(enabled ? ['fluid_initial_pause_button', 'fluid_initial_play_button'] : []);
            await expect(bigButton(page)).toBeHidden();
        });
    }

    test.describe('on a touch screen', () => {
        test.use({ hasTouch: true });

        test('should start the video with one tap on the big play button', async ({ page }) => {
            await openPlayer(page);
            await bigButton(page).tap();
            await expect(poster(page)).toHaveCount(0);
            await expectContentPlaying(page); // A tap that counts twice would pause it again
        });
    });
});
