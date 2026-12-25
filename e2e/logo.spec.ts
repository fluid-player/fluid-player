import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * layoutControls.logo: the publisher's logo on top of the video
 */
test.describe('logo', () => {

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        // Keep ad tracking off the network
        await page.context().route('http://www.example.com/**', (route) => route.fulfill({ status: 200, body: '' }));
    });

    test('should not add a logo without an imageUrl', async ({ page }) => {
        await openPlayer(page, { logo: null });
        await expect(page.locator('.logo_holder')).toHaveCount(0);

        await play(page);
        await expect(page.locator('.logo_holder')).toHaveCount(0);
    });

    for (const position of [undefined, 'top left', 'top right', 'bottom left', 'bottom right']) {
        test(`position: should show the logo at the ${position ?? 'top left by default'}`, async ({ page }) => {
            await openPlayer(page, { logo: { position, imageMargin: '10px 20px' } });

            await expectLogoAt(page, position ?? 'top left', { x: 20, y: 10 });
        });
    }

    test('should use a margin of 2px and full opacity by default', async ({ page }) => {
        await openPlayer(page);

        await expectLogoAt(page, 'top left', { x: 2, y: 2 });
        await expect(logo(page)).toHaveCSS('opacity', '1');
    });

    test('opacity: should make the logo transparent', async ({ page }) => {
        await openPlayer(page, { logo: { opacity: 0.4 } });

        await expect(logo(page)).toHaveCSS('opacity', '0.4');
    });

    test('should stay in its corner in fullscreen and in the miniplayer', async ({ page }) => {
        await openPlayer(page, { logo: { position: 'top right' } });
        await play(page);
        const normalWidth = await videoWidth(page);

        await page.locator('.fluid_control_fullscreen').click();
        await expect.poll(() => videoWidth(page)).toBeGreaterThan(normalWidth);
        await expectLogoAt(page, 'top right', { x: 2, y: 2 });

        await page.locator('.fluid_control_fullscreen').click();
        await expect.poll(() => videoWidth(page)).toBe(normalWidth);

        await page.evaluate(() => (window as any).instance.toggleMiniPlayer(true));
        await expect.poll(() => videoWidth(page)).toBeLessThan(normalWidth);
        await expectLogoAt(page, 'top right', { x: 2, y: 2 });
    });

    test('clickUrl: should open the page in a new tab and keep the content playing', async ({ page }) => {
        await openPlayer(page, { logo: { clickUrl: '/static/media/poster.jpg' } });
        await expect(logo(page)).toHaveCSS('cursor', 'pointer');
        await play(page);

        const popup = page.waitForEvent('popup');
        await logo(page).click();
        await expect(await popup).toHaveURL(/\/static\/media\/poster\.jpg$/);
        expect(await isPaused(page)).toBe(false);
    });

    test('should not open anything when the logo has no clickUrl', async ({ page, context }) => {
        await openPlayer(page);
        await logo(page).click();

        // A page that wrongly opens needs a moment
        await page.waitForTimeout(500);
        expect(context.pages()).toHaveLength(1);
    });

    test('mouseOverImageUrl: should swap the image while the mouse is on the logo', async ({ page }) => {
        await openPlayer(page, { logo: { mouseOverImageUrl: '/static/media/logo_hover.png' } });
        await expect(logo(page)).toHaveAttribute('src', '/static/media/logo.png');

        await logo(page).hover();
        await expect(logo(page)).toHaveAttribute('src', '/static/media/logo_hover.png');

        await page.mouse.move(400, 300);
        await expect(logo(page)).toHaveAttribute('src', '/static/media/logo.png');
    });

    test('should stay on screen when the control bar hides', async ({ page }) => {
        await openPlayer(page, { controlBar: { autoHide: true, autoHideTimeout: 1 } });
        await play(page);

        await expect(controlBar(page)).toBeHidden();
        await expect(logo(page)).toBeVisible();
    });

    test('hideWithControls: should hide and show together with the control bar', async ({ page }) => {
        await openPlayer(page, {
            logo: { hideWithControls: true },
            controlBar: { autoHide: true, autoHideTimeout: 1 },
        });
        await expect(logo(page)).toBeVisible();
        await play(page);

        await expect(controlBar(page)).toBeHidden();
        await expect(logo(page)).toBeHidden();

        await wakeControls(page);
        await expect(controlBar(page)).toBeVisible();
        await expect(logo(page)).toBeVisible();

        await expect(controlBar(page)).toBeHidden();
        await expect(logo(page)).toBeHidden();

        // Both stay on screen while the content is paused
        await page.keyboard.press('Space');
        await expect.poll(() => isPaused(page)).toBe(true);
        await page.waitForTimeout(1500);
        await expect(controlBar(page)).toBeVisible();
        await expect(logo(page)).toBeVisible();
    });

    test('should hide during a preRoll and come back with the content', async ({ page }) => {
        await openPlayer(page, { ads: [{ roll: 'preRoll' }] });
        await expect(logo(page)).toBeVisible();

        await playPauseButton(page).click();
        await waitForAd(page);
        await expect(logo(page)).toBeHidden();

        await waitForContent(page);
        await expect(logo(page)).toBeVisible();
    });

    test('should hide during a midRoll and come back when the ad is skipped', async ({ page }) => {
        await openPlayer(page, { ads: [{ roll: 'midRoll', timer: 2 }] });
        await play(page);
        await expect(logo(page)).toBeVisible();

        await waitForAd(page);
        await expect(logo(page)).toBeHidden();

        await skipAd(page);
        await waitForContent(page);
        await expect(logo(page)).toBeVisible();
    });

    test('hideWithControls: should stay hidden during an ad when the control bar shows', async ({ page }) => {
        await openPlayer(page, {
            logo: { hideWithControls: true },
            controlBar: { autoHide: true, autoHideTimeout: 1 },
            ads: [{ roll: 'preRoll' }],
        });
        await playPauseButton(page).click();
        await waitForAd(page);

        await expect(controlBar(page)).toBeHidden();
        await wakeControls(page);
        await expect(controlBar(page)).toBeVisible();
        await expect(logo(page)).toBeHidden();

        await playPauseButton(page).click();
        await expect.poll(() => isPaused(page)).toBe(true);
        await expect(logo(page)).toBeHidden();
    });

    test('showOverAds: should stay on screen during a linear ad and after it', async ({ page }) => {
        await openPlayer(page, { logo: { showOverAds: true }, ads: [{ roll: 'preRoll' }] });
        await playPauseButton(page).click();
        await waitForAd(page);
        await expect(logo(page)).toBeVisible();

        await skipAd(page);
        await waitForContent(page);
        await expect(logo(page)).toBeVisible();
    });

    test('should stay on screen during an overlay ad', async ({ page }) => {
        await openPlayer(page, { ads: [{ roll: 'preRoll', vastTag: '/static/vast_nonlinear_e2e.xml' }] });
        await playPauseButton(page).click();

        await expect(page.locator('.fluid_nonLinear_ad')).toBeVisible();
        await expect(logo(page)).toBeVisible();
    });
});

type Options = { logo?: object | null, controlBar?: object, ads?: object[] };

const video = (page: Page) => page.locator('video');
const logo = (page: Page) => page.locator('.logo_holder img');
const controlBar = (page: Page) => page.locator('.fluid_controls_container');
const playPauseButton = (page: Page) => page.locator('.fluid_control_playpause');
const isPaused = (page: Page) => page.evaluate(() => document.querySelector('video')!.paused);
const currentFile = (page: Page) => page.evaluate(() => document.querySelector('video')!.currentSrc.split('/').pop());
const videoWidth = async (page: Page) => (await video(page).boundingBox())!.width;

async function openPlayer(page: Page, options: Options = {}) {
    const params = new URLSearchParams(Object.entries(options).map(([name, value]) => [name, JSON.stringify(value)]));
    await page.goto(`/logo.html?${params}`);
    await page.waitForFunction(() => document.querySelector('video')!.readyState >= 1);
}

/** Start the content and let it get past the start */
async function play(page: Page) {
    await playPauseButton(page).click();
    await waitForVideoToPlay(video(page));
    await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(0.3);
}

async function waitForAd(page: Page) {
    await expect.poll(() => currentFile(page), { timeout: 10000 }).toBe('ad_5s.mp4');
    await waitForVideoToPlay(video(page));
}

async function waitForContent(page: Page) {
    await expect.poll(() => currentFile(page), { timeout: 15000 }).toBe('content_60s.mp4');
    await waitForVideoToPlay(video(page));
}

/** Move the mouse over the video, away from the logo, so the player shows its controls */
async function wakeControls(page: Page) {
    const box = (await video(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 20);
}

/** Check the distance between the logo and the edges of the video at the given corner */
async function expectLogoAt(page: Page, position: string, margin: { x: number, y: number }) {
    await expect(logo(page)).toBeVisible();
    // The image has no size until it is loaded
    await expect.poll(async () => (await logo(page).boundingBox())!.width).toBe(200);

    const videoBox = (await video(page).boundingBox())!;
    const logoBox = (await logo(page).boundingBox())!;
    const x = position.includes('right')
        ? videoBox.x + videoBox.width - logoBox.x - logoBox.width
        : logoBox.x - videoBox.x;
    const y = position.includes('bottom')
        ? videoBox.y + videoBox.height - logoBox.y - logoBox.height
        : logoBox.y - videoBox.y;

    expect(Math.abs(x - margin.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(y - margin.y)).toBeLessThanOrEqual(1);
}
