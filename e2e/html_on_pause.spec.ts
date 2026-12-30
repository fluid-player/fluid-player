import { test, expect, Page } from '@playwright/test';
import { skipAd } from './functions/ads';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * layoutControls.htmlOnPauseBlock: the page's own HTML (often a promotion), shown while the content is paused
 */
test.describe('HTML block on pause', () => {

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        // Keep ad tracking off the network
        await page.context().route('http://www.example.com/**', (route) => route.fulfill({ status: 200, body: '' }));
    });

    test('should only show the block while the content is paused, centered and in the configured size', async ({ page }) => {
        await openPlayer(page);
        await expect(block(page)).toBeHidden();

        await play(page);
        await expect(block(page)).toBeHidden();

        await playPauseButton(page).click();
        await expect(block(page)).toBeVisible();
        await expect(block(page)).toHaveText('Paused Offer');
        await expectCenteredOverVideo(page, { width: 300, height: 200 });

        await playPauseButton(page).click();
        await expect(block(page)).toBeHidden();
        await waitForVideoToPlay(video(page));

        await playPauseButton(page).click();
        await expect(block(page)).toBeVisible();
    });

    test('should resume the content when the block is clicked', async ({ page }) => {
        await openPlayer(page);
        await play(page);
        await playPauseButton(page).click();

        // On the block itself, next to the link
        await page.locator('.pause-promo').click({ position: { x: 10, y: 150 } });

        await expect(block(page)).toBeHidden();
        await waitForVideoToPlay(video(page));
    });

    test('should open a link inside the block', async ({ page }) => {
        await openPlayer(page);
        await play(page);
        await playPauseButton(page).click();

        const popup = page.waitForEvent('popup');
        await block(page).getByRole('link', { name: 'Offer' }).click();
        await expect(await popup).toHaveURL(/\/static\/media\/logo\.png$/);
    });

    test('should follow pausing and playing with the keyboard', async ({ page }) => {
        await openPlayer(page);
        await play(page);

        await page.keyboard.press('Space');
        await expect(block(page)).toBeVisible();
        await page.keyboard.press('Space');
        await expect(block(page)).toBeHidden();
    });

    test('should follow pausing and playing through the API', async ({ page }) => {
        await openPlayer(page);
        await play(page);

        await page.evaluate(() => (window as any).instance.pause());
        await expect(block(page)).toBeVisible();
        await page.evaluate(() => (window as any).instance.play());
        await expect(block(page)).toBeHidden();
    });

    test('should stay on screen while seeking in a paused video', async ({ page }) => {
        await openPlayer(page);
        await play(page);
        await playPauseButton(page).click();

        const progressBar = (await page.locator('.fluid_controls_progress_container').boundingBox())!;
        await page.mouse.click(progressBar.x + progressBar.width / 2, progressBar.y + progressBar.height / 2);

        await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(25);
        await expect(block(page)).toBeVisible();
    });

    test('should stay centered over the video in fullscreen and in the miniplayer', async ({ page }) => {
        await openPlayer(page);
        await play(page);
        await playPauseButton(page).click();
        const normalWidth = (await video(page).boundingBox())!.width;

        await page.locator('.fluid_control_fullscreen').click();
        await expect.poll(async () => (await video(page).boundingBox())!.width).toBeGreaterThan(normalWidth);
        await expectCenteredOverVideo(page, { width: 300, height: 200 });

        await page.locator('.fluid_control_fullscreen').click();
        await expect.poll(async () => (await video(page).boundingBox())!.width).toBe(normalWidth);

        await page.evaluate(() => (window as any).instance.toggleMiniPlayer(true));
        await expect.poll(async () => (await video(page).boundingBox())!.width).toBeLessThan(normalWidth);
        await expectCenteredOverVideo(page, { width: 300, height: 200 });
    });

    test('should fill the player without a configured size, with the controls still usable', async ({ page }) => {
        await openPlayer(page, { block: { html: '<div class="pause-promo">Full size</div>' } });
        await play(page);
        await playPauseButton(page).click();

        const { width, height } = (await video(page).boundingBox())!;
        await expectCenteredOverVideo(page, { width, height });

        // Playwright refuses to click a button that something else covers
        await playPauseButton(page).click();
        await expect(block(page)).toBeHidden();
        await waitForVideoToPlay(video(page));
    });

    test('should replace the content and size with setHtmlOnPauseBlock, also while it is shown', async ({ page }) => {
        await openPlayer(page);
        await setBlock(page, { html: '<div class="pause-promo">Second</div>', width: 400, height: 100 });
        await expect(block(page)).toBeHidden();

        await play(page);
        await playPauseButton(page).click();
        await expect(block(page)).toHaveText('Second');
        await expectCenteredOverVideo(page, { width: 400, height: 100 });

        // Without a size, the block keeps the one it had
        await setBlock(page, { html: '<div class="pause-promo">Third</div>' });
        await expect(block(page)).toBeVisible();
        await expect(block(page)).toHaveText('Third');
        await expectCenteredOverVideo(page, { width: 400, height: 100 });
    });

    test('should not show the block when the video has ended, but show it again after a replay', async ({ page }) => {
        await openPlayer(page);
        await play(page);
        await page.evaluate(() => (window as any).instance.skipTo(59));
        await page.waitForFunction(() => document.querySelector('video')!.ended);
        await expect(block(page)).toBeHidden();

        await playPauseButton(page).click();
        await waitForVideoToPlay(video(page));
        await expect(block(page)).toBeHidden();
        await playPauseButton(page).click();
        await expect(block(page)).toBeVisible();
    });

    test('should not cover a paused linear ad, only the content after it', async ({ page }) => {
        await openPlayer(page, { ads: [{ roll: 'preRoll' }] });
        await playPauseButton(page).click();
        await expect.poll(() => currentFile(page)).toBe('ad_5s.mp4');
        await waitForVideoToPlay(video(page));

        await playPauseButton(page).click();
        await expect.poll(() => isPaused(page)).toBe(true);
        // A block that wrongly appears needs a moment
        await page.waitForTimeout(500);
        await expect(block(page)).toBeHidden();

        await playPauseButton(page).click();
        await skipAd(page);
        await expect.poll(() => currentFile(page)).toBe('content_60s.mp4');
        await waitForVideoToPlay(video(page));
        await expect(block(page)).toBeHidden();

        await playPauseButton(page).click();
        await expect(block(page)).toBeVisible();
    });

    test('should show the block when the pause ad (onPauseRoll) has no ad to show', async ({ page }) => {
        const vastResponse = page.waitForResponse('**/vast_no_ad.xml');
        await openPlayer(page, { ads: [{ roll: 'onPauseRoll', vastTag: '/static/vast_no_ad.xml' }] });
        await play(page);
        await vastResponse;

        await playPauseButton(page).click();
        await expect(block(page)).toBeVisible();
        await expect(page.locator('.fluid_nonLinear_ad')).toHaveCount(0);
    });
});

type Block = { html: string, width?: number, height?: number };

const video = (page: Page) => page.locator('video');
const block = (page: Page) => page.locator('.fluid_html_on_pause_container');
const playPauseButton = (page: Page) => page.locator('.fluid_control_playpause');
const isPaused = (page: Page) => page.evaluate(() => document.querySelector('video')!.paused);
const currentFile = (page: Page) => page.evaluate(() => document.querySelector('video')!.currentSrc.split('/').pop());

async function openPlayer(page: Page, options: { block?: Block, ads?: object[] } = {}) {
    const params = new URLSearchParams(Object.entries(options).map(([name, value]) => [name, JSON.stringify(value)]));
    await page.goto(`/html_on_pause.html?${params}`);
    await page.waitForFunction(() => document.querySelector('video')!.readyState >= 1);
}

/** Start the content and let it get past the start */
async function play(page: Page) {
    await playPauseButton(page).click();
    await waitForVideoToPlay(video(page));
    await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(0.3);
}

async function setBlock(page: Page, newBlock: Block) {
    await page.evaluate((value) => (window as any).instance.setHtmlOnPauseBlock(value), newBlock);
}

async function expectCenteredOverVideo(page: Page, size: { width: number, height: number }) {
    await expect(block(page)).toBeVisible();
    const videoBox = (await video(page).boundingBox())!;
    const blockBox = (await block(page).boundingBox())!;

    expect(Math.abs(blockBox.width - size.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(blockBox.height - size.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(blockBox.x + blockBox.width / 2 - (videoBox.x + videoBox.width / 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(blockBox.y + blockBox.height / 2 - (videoBox.y + videoBox.height / 2))).toBeLessThanOrEqual(1);
}
