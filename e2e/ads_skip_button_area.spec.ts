import { test, expect, Page, Locator } from '@playwright/test';
import { setVideoCurrentTime } from './functions/video';

/**
 * The whole skip button skips the ad, not only the words "Skip Ad" inside it.
 * IAB VAST 4.0: the "skip" tracking event is for a viewer who uses the skip control.
 */

const CONTENT_MEDIA = 'content_60s.mp4';
const LOADED = 'vastLoadedCallback';
const SKIPPED = 'vastVideoSkippedCallback';
const ENDED = 'vastVideoEndedCallback';

const ADS = [
    { type: 'VAST', vastTag: '/static/vast_linear_e2e.xml', media: 'ad_5s.mp4' },
    { type: 'VPAID', vastTag: '/static/e2e/vpaid_interaction.xml', media: 'ad_15s.mp4' },
];

type Point = { x: number, y: number };

/** Points on the button but outside the words, 3 px from its edge */
async function edgePoints(button: Locator): Promise<Record<string, Point>> {
    const { x, y, width, height } = (await button.boundingBox())!;
    const [left, right, top, bottom] = [x + 3, x + width - 3, y + 3, y + height - 3];
    return {
        'top left corner': { x: left, y: top },
        'top edge': { x: x + width / 2, y: top },
        'left edge': { x: left, y: y + height / 2 },
        'bottom right corner': { x: right, y: bottom },
    };
}

/** Opens the page and records the requested tracking URLs. The advertiser's page counts as a request too */
async function openPlayer(page: Page, vastTag: string): Promise<string[]> {
    const hits: string[] = [];
    await page.context().route(/^https?:\/\/www\.example\.com\//, async (route) => {
        hits.push(new URL(route.request().url()).pathname);
        await route.fulfill({ status: 200, contentType: 'text/html', body: '' });
    });
    await page.goto(`/ads_vast_callbacks.html?vastTag=${vastTag}`);
    return hits;
}

const player = (page: Page) => page.locator('#fluid_video_wrapper_fluid-player-e2e-case');
const skipHits = (hits: string[]) => hits.filter((path) => path.endsWith('/skip'));
const getCallbacks = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).calledCallbacks);

const currentMedia = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentSrc.split('/').pop());

/** The ad was skipped exactly once and the advertiser's page wasn't opened */
async function expectSkippedOnce(page: Page, hits: string[]): Promise<void> {
    await expect.poll(() => currentMedia(page)).toBe(CONTENT_MEDIA);
    const video = page.locator('video');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5);

    await expect(page.locator('.skip_button')).toHaveCount(0);
    expect(skipHits(hits)).toHaveLength(1);
    expect(await getCallbacks(page)).toEqual([LOADED, SKIPPED, ENDED]);
    expectNoClickThrough(page, hits);
    // The link inside the button has href="#"
    expect(page.url()).not.toContain('#');
}

function expectNoClickThrough(page: Page, hits: string[]): void {
    expect(page.context().pages()).toHaveLength(1);
    expect(hits.filter((path) => /click|landing/i.test(path))).toEqual([]);
}

for (const { type, vastTag, media } of ADS) {
    test.describe(`skip button of a ${type} ad`, () => {

        for (const point of ['top left corner', 'bottom right corner']) {
            test(`click on the ${point} should skip the ad once`, async ({ page }) => {
                const hits = await openPlayer(page, vastTag);
                await player(page).click();
                await expect(page.locator('.js-skipHref')).toBeVisible({ timeout: 15000 });

                const { x, y } = (await edgePoints(page.locator('.skip_button')))[point];
                await page.mouse.click(x, y);

                await expectSkippedOnce(page, hits);
            });
        }

        test('click on the words should skip the ad once', async ({ page }) => {
            const hits = await openPlayer(page, vastTag);
            await player(page).click();
            await page.locator('.js-skipHref').click({ timeout: 15000 });

            await expectSkippedOnce(page, hits);
        });

        test('clicks during the countdown should not skip the ad or open the advertiser\'s page', async ({ page }) => {
            const hits = await openPlayer(page, vastTag);
            await player(page).click();
            const skipButton = page.locator('.skip_button');
            await expect(skipButton).toHaveText(/Skip ad in/, { timeout: 15000 });

            for (const { x, y } of Object.values(await edgePoints(skipButton))) {
                await page.mouse.click(x, y);
            }
            await expect(skipButton).toHaveClass(/skip_button_disabled/);

            // The ad went on: its countdown ends and the button can be used
            await expect(page.locator('.js-skipHref')).toBeVisible();
            expect(await currentMedia(page)).toBe(media);
            expect(skipHits(hits)).toEqual([]);
            expect(await getCallbacks(page)).toEqual([LOADED]);
            expectNoClickThrough(page, hits);
        });

        test('Enter on the focused words should skip the ad once', async ({ page }) => {
            const hits = await openPlayer(page, vastTag);
            // Not started with a click: after one, the player's own shortcuts handle Enter
            await page.evaluate(() => (window as any).instance.play());
            const skipLink = page.locator('.js-skipHref');
            await expect(skipLink).toBeVisible({ timeout: 15000 });

            await skipLink.focus();
            await page.keyboard.press('Enter');

            await expectSkippedOnce(page, hits);
        });

        test.describe('touch', () => {
            test.use({ hasTouch: true, viewport: { width: 400, height: 700 } });

            test('tap on the top left corner should skip the ad once, but only after the countdown', async ({ page }) => {
                const hits = await openPlayer(page, vastTag);
                await player(page).tap();
                const skipButton = page.locator('.skip_button');
                await expect(skipButton).toHaveText(/Skip ad in/, { timeout: 15000 });

                // During the countdown a tap does nothing
                const countdown = (await edgePoints(skipButton))['top left corner'];
                await page.touchscreen.tap(countdown.x, countdown.y);
                await expect(skipButton).toHaveClass(/skip_button_disabled/);
                expectNoClickThrough(page, hits);

                await expect(page.locator('.js-skipHref')).toBeVisible({ timeout: 15000 });

                const { x, y } = (await edgePoints(skipButton))['top left corner'];
                await page.touchscreen.tap(x, y);

                await expectSkippedOnce(page, hits);
            });
        });
    });
}

test('a VPAID ad that ends by itself should not leave its skip button to the next ad of the pod', async ({ page }) => {
    const hits = await openPlayer(page, '/static/e2e/vpaid_pod_skippable.xml');
    await player(page).click();
    const skipButton = page.locator('.skip_button');
    await expect(skipButton.locator('.js-skipHref')).toBeVisible({ timeout: 15000 });

    await setVideoCurrentTime(page.locator('video'), 14);
    await expect.poll(() => hits, { timeout: 15000 }).toContain('/vpaid-pod2/start');

    await expect(skipButton).toHaveCount(1);
    await expect(skipButton).toHaveText(/Skip ad in/);
    await expect(skipButton.locator('.js-skipHref')).toBeVisible();
    const { x, y } = (await edgePoints(skipButton))['top left corner'];
    await page.mouse.click(x, y);

    await expectSkippedOnce(page, hits);
    expect(skipHits(hits)).toEqual(['/vpaid-pod2/skip']);
});

test('an error in vastVideoSkippedCallback should not keep the viewer in a VPAID ad', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const hits = await openPlayer(page, '/static/e2e/vpaid_interaction.xml');
    await player(page).click();
    await expect(page.locator('.js-skipHref')).toBeVisible({ timeout: 15000 });

    await page.evaluate((skipped) => {
        // Every callback of the page reports its name with push
        const { calledCallbacks } = window as any;
        calledCallbacks.push = (name: string) => {
            if (name === skipped) {
                throw new Error('error in the publisher\'s callback');
            }
        };
    }, SKIPPED);
    await page.locator('.js-skipHref').click();

    await expect.poll(() => currentMedia(page)).toBe(CONTENT_MEDIA);
    await expect(page.locator('.skip_button')).toHaveCount(0);
    expect(skipHits(hits)).toHaveLength(1);
    expect(errors.join()).toContain('error in the publisher\'s callback');
});

test('destroying the player in vastVideoSkippedCallback should not lose the skip request of a VPAID ad, or start the next ad', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const hits = await openPlayer(page, '/static/e2e/vpaid_pod_skippable.xml');
    await player(page).click();
    await expect(page.locator('.js-skipHref')).toBeVisible({ timeout: 15000 });

    await page.evaluate((skipped) => {
        // Every callback of the page reports its name with push
        const { calledCallbacks, instance } = window as any;
        calledCallbacks.push = (name: string) => {
            if (name === skipped) {
                instance.destroy();
            }
        };
    }, SKIPPED);
    await page.locator('.js-skipHref').click();

    await expect(player(page)).toHaveCount(0);
    await expect.poll(() => skipHits(hits)).toHaveLength(1);
    expect(errors).toEqual([]);
});

for (const where of ['edge of the button', 'words']) {
    test(`a click on the ${where} should skip once on a page with its own click handlers`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const hits = await openPlayer(page, '/static/vast_linear_e2e.xml');
        await player(page).click();
        const skipLink = page.locator('.js-skipHref');
        await expect(skipLink).toBeVisible({ timeout: 15000 });

        await page.locator('.skip_button').evaluate((button) => {
            const link = button.querySelector<HTMLElement>('.js-skipHref')!;
            button.onclick = () => link.click();
            link.addEventListener('click', (event) => event.stopPropagation());
        });

        if (where === 'words') {
            await skipLink.click();
        } else {
            const { x, y } = (await edgePoints(page.locator('.skip_button')))['top left corner'];
            await page.mouse.click(x, y);
        }

        await expectSkippedOnce(page, hits);
        expect(errors).toEqual([]);
    });
}

test('a double click on the edge of the skip button should not open the page of the next ad', async ({ page }) => {
    await page.route('**/e2e-track/**', (route) => route.fulfill({ status: 200, body: '' }));
    await page.context().route('**/e2e-landing/**', (route) => route.fulfill({ contentType: 'text/html', body: 'landing' }));
    await openPlayer(page, '/static/e2e/vast_pod_three_ads.xml');
    await player(page).click();
    await expect(page.locator('.js-skipHref')).toBeVisible({ timeout: 15000 });

    // The countdown button of the next ad is a little narrower, so this point is not on it
    const { x, y, height } = (await page.locator('.skip_button').boundingBox())!;
    const point = [x + 1, y + height / 2] as const;

    // Stop the clock: how fast the next ad loads must not matter
    const now = Date.now();
    await page.clock.setFixedTime(now);
    await page.mouse.click(...point);
    await expect.poll(() => currentMedia(page)).toBe('ad_pod_2of3.mp4');
    await expect(page.locator('.vast_clickthrough_layer')).toBeAttached();
    await page.mouse.click(...point);

    await expect(page.locator('video')).toHaveJSProperty('paused', false);
    expect(page.context().pages()).toHaveLength(1);

    // A later click is meant for the ad
    await page.clock.setFixedTime(now + 1000);
    const landingPage = page.waitForEvent('popup');
    await page.mouse.click(...point);
    await expect(await landingPage).toHaveURL(/\/e2e-landing\/pod2$/);
});
