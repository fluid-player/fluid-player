import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

/**
 * Options for how a linear ad is shown: `adClickable`, `adText`, `adTextPosition`, `adCTATextPosition`,
 * the skip button captions, and the ad countdown.
 * Set in `vastOptions` they apply to all ads, set in the `adList` entry they only apply to that ad.
 */
const SKIPPABLE = '/static/vast_linear_e2e.xml'; // skipoffset of 2 seconds
const AD_TEXT = '.fluid_ad_playing';
const CTA = '.fluid_ad_cta';
const SKIP_BUTTON = '.skip_button';
const CLICK_LAYER = '.vast_clickthrough_layer';

type Options = Record<string, string | boolean>;

test.describe('VAST linear ad display options', () => {
    let seen: string[];

    test.beforeEach(async ({ context }) => {
        console.log(`Running ${test.info().title}`);
        seen = [];

        // Answer the ad tracking and the landing page here, so nothing reaches the network
        await context.route('http://www.example.com/**', (route) => {
            seen.push(new URL(route.request().url()).pathname);
            return route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' });
        });
    });

    /** Start the preRoll with options for this ad and for all ads */
    const startAd = async (page: Page, ad: Options = {}, vastOptions: Options = {}) => {
        await page.goto(`/ads_linear_options.html?${new URLSearchParams({
            ad: JSON.stringify(ad),
            vastOptions: JSON.stringify(vastOptions),
        })}`);
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
        // Added once the ad has loaded, together with the texts and buttons
        await page.locator('.ad_countdown').waitFor({ state: 'attached', timeout: 15000 });
        await waitForVideoToPlay(page.locator('video'));
    };

    const isPaused = (page: Page) => page.locator('video').evaluate((video: HTMLVideoElement) => video.paused);

    const box = async (page: Page, selector: string) => {
        const rect = await page.locator(selector).boundingBox();
        expect(rect).not.toBeNull();
        return rect!;
    };

    /** Check which corner of the player an element is in: 'top left', 'bottom right', ... */
    const expectPosition = async (page: Page, selector: string, position: string) => {
        const player = await box(page, 'video');
        const element = await box(page, selector);
        const above = element.y - player.y;
        const below = player.y + player.height - (element.y + element.height);
        const left = element.x - player.x;
        const right = player.x + player.width - (element.x + element.width);

        // Inside the player
        expect(Math.min(above, below, left, right)).toBeGreaterThanOrEqual(-1);
        expect(`${above < below ? 'top' : 'bottom'} ${left < right ? 'left' : 'right'}`).toBe(position);
    };

    const clickCases: { name: string, ad: Options, vastOptions: Options, clickable: boolean }[] = [
        { name: 'false for all ads', ad: {}, vastOptions: { adClickable: false }, clickable: false },
        { name: 'false for one ad', ad: { adClickable: false }, vastOptions: {}, clickable: false },
        { name: 'true for one ad, false for all ads', ad: { adClickable: true }, vastOptions: { adClickable: false }, clickable: true },
    ];

    for (const { name, ad, vastOptions, clickable } of clickCases) {
        test(`adClickable ${name}: clicking the ad should ${clickable ? '' : 'only pause it, and not '}open the landing page`, async ({ page, context }) => {
            await startAd(page, ad, vastOptions);
            await expect(page.locator(CLICK_LAYER)).toHaveCount(clickable ? 1 : 0);

            const player = await box(page, 'video');
            await page.mouse.click(player.x + player.width / 2, player.y + player.height / 2);
            await expect.poll(() => isPaused(page)).toBe(true);

            if (clickable) {
                await expect.poll(() => seen).toContain('/clickthrough');
                await expect.poll(() => seen).toContain('/click-tracking-1');
                expect(context.pages()).toHaveLength(2);
            } else {
                // Give a wrongly opened page the time to show up
                await page.waitForTimeout(500);
                expect(context.pages()).toHaveLength(1);
                expect(seen.filter((path) => path.includes('click'))).toEqual([]);
                // The CTA button still leads to the advertiser
                await expect(page.locator(CTA)).toBeVisible();
            }
        });
    }

    test('adText: should show at the top left during the ad only', async ({ page }) => {
        await startAd(page, { adText: 'Advertisement' });

        await expect(page.locator(AD_TEXT)).toHaveText('Advertisement');
        await expectPosition(page, AD_TEXT, 'top left');

        await expect(page.locator(AD_TEXT)).toHaveCount(0, { timeout: 15000 });
        await expect(page.locator('.ad_countdown')).toHaveCount(0);
        await waitForVideoToPlay(page.locator('video'));
    });

    test('adText: should not show anything when it is not set', async ({ page }) => {
        await startAd(page);
        await expect(page.locator(CTA)).toBeVisible();
        await expect(page.locator(AD_TEXT)).toHaveCount(0);
    });

    // The CTA button is in the opposite corner
    for (const [adTextPosition, adCTATextPosition] of [
        ['top right', 'bottom left'],
        ['bottom left', 'top right'],
        ['bottom right', 'top left'],
    ]) {
        test(`positions: should show the text at the ${adTextPosition} and the CTA button at the ${adCTATextPosition}`, async ({ page }) => {
            await startAd(page, { adText: 'Advertisement' }, { adTextPosition, adCTATextPosition });
            await expectPosition(page, AD_TEXT, adTextPosition);
            await expectPosition(page, CTA, adCTATextPosition);
        });
    }

    test('positions: should prefer the position of the ad over the one for all ads', async ({ page }) => {
        await startAd(
            page,
            { adText: 'Advertisement', adTextPosition: 'top right', adCTATextPosition: 'top left' },
            { adTextPosition: 'bottom left', adCTATextPosition: 'bottom right' }
        );
        await expectPosition(page, AD_TEXT, 'top right');
        await expectPosition(page, CTA, 'top left');
    });

    test('positions: should use the default corners when the value is not supported', async ({ page }) => {
        await startAd(page, { adText: 'Advertisement', adTextPosition: 'center', adCTATextPosition: 'center' });
        await expectPosition(page, AD_TEXT, 'top left');
        await expectPosition(page, CTA, 'bottom right');
    });

    test('positions: should show the CTA button above the skip button', async ({ page }) => {
        await startAd(page, { vastTag: SKIPPABLE });
        await expectPosition(page, CTA, 'bottom right');
        await expectPosition(page, SKIP_BUTTON, 'bottom right');

        const cta = await box(page, CTA);
        const skipButton = await box(page, SKIP_BUTTON);
        expect(cta.y + cta.height).toBeLessThanOrEqual(skipButton.y);
    });

    test('skip captions: should show the custom captions before and after the skip offset', async ({ page }) => {
        await startAd(page, { vastTag: SKIPPABLE }, {
            skipButtonCaption: 'Wait [seconds] sec',
            skipButtonClickCaption: 'Go to <b>video</b>',
        });

        await expect(page.locator(SKIP_BUTTON)).toHaveText(/^Wait [12] sec$/);

        // HTML is allowed, the default caption has an icon in it
        const skipLink = page.locator(`${SKIP_BUTTON} a`);
        await expect(skipLink).toHaveText('Go to video', { timeout: 10000 });
        await expect(skipLink.locator('b')).toHaveText('video');

        await skipLink.click();
        await expect(page.locator(SKIP_BUTTON)).toHaveCount(0);
        await expect.poll(() => seen).toContain('/skip');
    });

    test('countdown: should show the time left in the ad while the control bar is hidden', async ({ page }) => {
        const countdown = page.locator('.ad_countdown');

        await startAd(page);
        // The control bar has its own time display, and is shown because the mouse just clicked the player
        await expect(countdown).toBeHidden();

        const player = await box(page, 'video');
        await page.mouse.move(player.x + player.width + 20, player.y);
        await expect(countdown).toBeVisible();

        // Read both in one go, right after the player updated the text. The ad is 5 seconds
        const samples = await page.evaluate(() => new Promise<{ text: string, time: number }[]>((resolve) => {
            const video = document.querySelector('video')!;
            const result: { text: string, time: number }[] = [];
            video.addEventListener('timeupdate', function sample() {
                const element = document.querySelector<HTMLElement>('.ad_countdown');
                if (!element || result.length === 5) {
                    video.removeEventListener('timeupdate', sample);
                    return resolve(result);
                }
                result.push({ text: element.innerText, time: video.currentTime });
            });
        }));

        expect(samples.length).toBeGreaterThan(2);
        for (const { text, time } of samples) {
            const left = Number(text.match(/^Ad -\s+00:(\d\d)$/)?.[1]);
            expect(Math.abs(left - (5 - time))).toBeLessThanOrEqual(1.1);
        }
    });
});
