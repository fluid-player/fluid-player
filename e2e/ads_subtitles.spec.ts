import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';

/**
 * Subtitles belong to the content: they hide during a linear ad, and continue with it afterwards.
 * The subtitle files have a new line every 4 seconds: "Line 1" from 0:00, "Line 2" from 0:04, "Line 3" from 0:08...
 */
const AD_5S = '/static/e2e/vast_wrapper_chain_inline.xml';
const AD_SKIPPABLE = '/static/vast_linear_skip_skippable.xml'; // 15 seconds, skippable after 3
const AD_POD = '/static/e2e/vast_ad_pod_linear.xml'; // 2 ads of 3 seconds
const OVERLAY = '/static/vast_nonlinear_e2e.xml'; // Shown for 6 seconds
const VPAID = '/static/e2e/vpaid_lifecycle.xml'; // 1.5 seconds
const CONTENT_FILE = 'content_60s.mp4';

type Sample = { file: string; time: number; text: string };

test.describe('ads with subtitles', () => {

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);

        // Answer all ad tracking here, so nothing reaches the network
        await page.context().route(/^http:\/\/(www\.example\.com|e2e-track\.test)\//, (route) =>
            route.fulfill({ status: 200, contentType: 'text/html', body: '' }));

        // Write down which subtitle is on screen in every frame, so a short flash is noticed too
        await page.addInitScript(() => {
            const samples: Sample[] = (window as any).subtitleSamples = [];
            const sample = () => {
                const video = document.querySelector('video');
                const container = document.querySelector('.fluid_subtitles_container');
                if (video && container) {
                    samples.push({
                        file: video.currentSrc.split('/').pop() as string,
                        time: video.currentTime,
                        text: container.textContent as string,
                    });
                }
                requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        });
    });

    const subtitle = (page: Page) => page.locator('.fluid_subtitles_container');
    const track = (page: Page, label: string) =>
        page.locator('.fluid_subtitle_list_item', { hasText: new RegExp(`^${label}$`) });

    /** Open the page with these ads. midRolls play at 0:06, while "Line 2" is on screen */
    const open = async (page: Page, ...ads: { roll: string; vastTag: string }[]) => {
        const adList = JSON.stringify(ads.map((ad) => ({ timer: 6, ...ad })));
        const subtitlesLoaded = page.waitForResponse('**/subtitles_every_4s_en.vtt');
        await page.goto(`/ads_subtitles.html?ads=${encodeURIComponent(adList)}`);
        await subtitlesLoaded;
        await expect(track(page, 'English').locator('.subtitle_button_icon')).toHaveClass(/subtitle_selected/);
    };

    const play = (page: Page) => page.locator('.fluid_controls_container .fluid_button_play').click();

    const openMenu = async (page: Page) => {
        await page.locator('.fluid_control_subtitles').click();
        await expect(page.locator('.fluid_subtitles_list')).toBeVisible();
    };

    /** Wait until the file is playing, past the given time */
    const waitForPlaying = (page: Page, file: string, time = 0) =>
        expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement, { file, time }) =>
            v.currentSrc.endsWith(file) && !v.paused && v.currentTime > time, { file, time }), { timeout: 20000 }).toBe(true);

    /**
     * Expect that no subtitle was on screen during the ad.
     * The first half second is left out: the player only updates the subtitles a few times per second
     */
    const expectNoSubtitlesDuring = async (page: Page, adFile: string) => {
        const samples: Sample[] = await page.evaluate(() => (window as any).subtitleSamples);
        const duringAd = samples.filter(({ file, time }) => file === adFile && time > 0.5);
        expect(duringAd.length).toBeGreaterThan(10);
        expect(duringAd.filter(({ text }) => text !== '')).toEqual([]);
    };

    test('should not show subtitles during a preRoll ad pod, and start them with the content', async ({ page }) => {
        await open(page, { roll: 'preRoll', vastTag: AD_POD });
        await play(page);

        await waitForPlaying(page, 'ad_pod_1of3.mp4', 1);
        await waitForPlaying(page, 'ad_pod_2of3.mp4', 1);
        await waitForPlaying(page, CONTENT_FILE);

        await expect(subtitle(page)).toHaveText('Line 1');
        await expectNoSubtitlesDuring(page, 'ad_pod_1of3.mp4');
        await expectNoSubtitlesDuring(page, 'ad_pod_2of3.mp4');
    });

    test('should hide the subtitle during a midRoll, and continue where the content was', async ({ page }) => {
        await open(page, { roll: 'midRoll', vastTag: AD_5S });
        await play(page);
        await expect(subtitle(page)).toHaveText('Line 2', { timeout: 10000 });

        await waitForPlaying(page, 'ad_5s.mp4', 1);
        await expect(subtitle(page)).toHaveText('');

        await waitForPlaying(page, CONTENT_FILE);
        await expect(subtitle(page)).toHaveText('Line 2');
        await expect(subtitle(page)).toHaveText('Line 3', { timeout: 10000 });
        await expectNoSubtitlesDuring(page, 'ad_5s.mp4');
    });

    test('should show the subtitles again after skipping a midRoll', async ({ page }) => {
        await open(page, { roll: 'midRoll', vastTag: AD_SKIPPABLE });
        await play(page);

        await waitForPlaying(page, 'ad_15s.mp4', 1);
        await skipAd(page);

        await waitForPlaying(page, CONTENT_FILE);
        await expect(subtitle(page)).toHaveText('Line 2');
        await expectNoSubtitlesDuring(page, 'ad_15s.mp4');
    });

    test('should keep the chosen language and font size after a midRoll', async ({ page }) => {
        await open(page, { roll: 'midRoll', vastTag: AD_5S });

        await openMenu(page);
        await track(page, 'Deutsch').click();
        await openMenu(page);
        await page.locator('.fluid_subtitles_list .fluid_sub_menu_button').click();
        await page.locator('.fluid_subtitle_size_button', { hasText: '150%' }).click();

        await play(page);
        await expect(subtitle(page)).toHaveText('Zeile 2', { timeout: 10000 });
        await waitForPlaying(page, 'ad_5s.mp4', 1);
        await waitForPlaying(page, CONTENT_FILE);

        await expect(subtitle(page)).toHaveText('Zeile 2');
        await expect(subtitle(page)).toHaveCSS('font-size', '24px'); // 150% of 16px
        await expect(track(page, 'Deutsch').locator('.subtitle_button_icon')).toHaveClass(/subtitle_selected/);
        await expectNoSubtitlesDuring(page, 'ad_5s.mp4');
    });

    test('should keep the subtitles off after a midRoll', async ({ page }) => {
        await open(page, { roll: 'midRoll', vastTag: AD_5S });

        await openMenu(page);
        await track(page, 'OFF').click();
        await play(page);
        await waitForPlaying(page, 'ad_5s.mp4', 1);
        await waitForPlaying(page, CONTENT_FILE, 6);

        const samples: Sample[] = await page.evaluate(() => (window as any).subtitleSamples);
        expect(samples.filter(({ text }) => text !== '')).toEqual([]);
        await expect(track(page, 'OFF').locator('.subtitle_button_icon')).toHaveClass(/subtitle_selected/);
    });

    test('should keep showing subtitles while an overlay is on screen', async ({ page }) => {
        await open(page, { roll: 'midRoll', vastTag: OVERLAY });
        await play(page);

        const overlay = page.locator('.fluid_nonLinear_ad');
        await expect(overlay).toBeVisible({ timeout: 10000 });
        await expect(subtitle(page)).toHaveText('Line 2');

        await expect(subtitle(page)).toHaveText('Line 3');
        await expect(overlay).toBeVisible();

        await expect(overlay).toBeHidden({ timeout: 10000 });
        await expect(subtitle(page)).toHaveText(/^Line [34]$/);
    });

    test('should continue the subtitles after a VPAID midRoll', async ({ page }) => {
        await open(page, { roll: 'midRoll', vastTag: VPAID });
        await play(page);

        const slot = page.locator('.fluid_vpaid_slot');
        await expect(slot).toBeAttached({ timeout: 10000 });
        await expect(slot).not.toBeAttached();

        await waitForPlaying(page, CONTENT_FILE);
        await expect(subtitle(page)).toHaveText('Line 2');
        await expect(subtitle(page)).toHaveText('Line 3', { timeout: 10000 });
    });
});
