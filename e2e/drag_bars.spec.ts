import { test, expect, Locator, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

// Single clicks on both bars are covered in playback_seek.spec.ts and volume_mute.spec.ts, thumbnails in timeline_preview.spec.ts.
const PRE_ROLL = JSON.stringify([{ roll: 'preRoll', vastTag: '/static/vast_linear_e2e.xml' }]);
const AD_DURATION = 5;
const CONTENT_DURATION = 60;

const video = (page: Page) => page.locator('video');
const progressBar = (page: Page) => page.locator('.fluid_controls_progress_container');
const progress = (page: Page) => page.locator('.fluid_controls_currentprogress');
const timeDisplay = (page: Page) => page.locator('.fluid_control_duration');
const hoverTime = (page: Page) => page.locator('.fluid_timeline_preview');
const volumeBar = (page: Page) => page.locator('.fluid_control_volume_container');
const muteButton = (page: Page) => page.locator('.fluid_control_mute');
const getVolume = (page: Page) => video(page).evaluate((element: HTMLVideoElement) => element.volume);

async function open(page: Page, ads: string = '[]'): Promise<void> {
    await page.goto(`/drag_bars.html?ads=${encodeURIComponent(ads)}`);
    await expect.poll(() => video(page).evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2);
}

async function start(page: Page, duration: number = CONTENT_DURATION): Promise<void> {
    await page.locator('.fluid_controls_container .fluid_button_play').click();
    await expect(video(page)).toHaveJSProperty('duration', duration);
    await waitForVideoToPlay(video(page));
}

/** Move the mouse to a part of the bar (0 is the start, 1 is the end), in small steps like a real mouse */
async function moveTo(page: Page, bar: Locator, part: number, offsetY: number = 0): Promise<void> {
    const box = (await bar.boundingBox())!;
    await page.mouse.move(box.x + box.width * part, box.y + box.height / 2 + offsetY, { steps: 5 });
}

async function expectTime(page: Page, seconds: number): Promise<void> {
    // One pixel of the progress bar is about 0.08 seconds
    await expect.poll(async () => Math.abs(await getVideoCurrentTime(video(page)) - seconds)).toBeLessThan(0.3);
}

async function expectVolume(page: Page, volume: number): Promise<void> {
    // One pixel of the volume bar is about 0.02
    await expect.poll(async () => Math.abs(await getVolume(page) - volume)).toBeLessThan(0.05);
}

test.describe('dragging the progress bar', () => {
    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);

        // Answer all ad tracking here, so nothing reaches the network
        await page.route('http://www.example.com/**', (route) => route.fulfill({ status: 200, body: '' }));
    });

    test('hovering should show the time at the mouse, without seeking', async ({ page }) => {
        await open(page);
        await expect(hoverTime(page)).toBeHidden();

        // Just past the exact second, so rounding can't show the previous one
        await moveTo(page, progressBar(page), 15.5 / CONTENT_DURATION);
        await expect(hoverTime(page)).toBeVisible();
        await expect(hoverTime(page)).toHaveText('00:15');

        await moveTo(page, progressBar(page), 45.5 / CONTENT_DURATION);
        await expect(hoverTime(page)).toHaveText('00:45');

        await moveTo(page, progressBar(page), 0.5, -100);
        await expect(hoverTime(page)).toBeHidden();
        expect(await getVideoCurrentTime(video(page))).toBe(0);
    });

    test('a paused video should follow the mouse until it is released, and stay paused', async ({ page }) => {
        await open(page);

        await moveTo(page, progressBar(page), 0.25);
        await page.mouse.down();
        await moveTo(page, progressBar(page), 0.75);
        await expectTime(page, 45);
        await expect(timeDisplay(page)).toHaveText(/^00:4[45] \/ 01:00$/);
        expect(parseFloat(await progress(page).evaluate((element) => element.style.width))).toBeCloseTo(75, 0);

        // Also backwards, in the same drag
        await moveTo(page, progressBar(page), 0.5);
        await expectTime(page, 30);

        await page.mouse.up();
        await moveTo(page, progressBar(page), 0.9);
        await expectTime(page, 30);
        await expect(video(page)).toHaveJSProperty('paused', true);
    });

    test('a playing video should pause while the bar is held, and continue from the new time', async ({ page }) => {
        await open(page);
        await start(page);

        await moveTo(page, progressBar(page), 0.2);
        await page.mouse.down();
        await expect(video(page)).toHaveJSProperty('paused', true);

        await moveTo(page, progressBar(page), 0.5);
        await expectTime(page, 30);
        await page.waitForTimeout(500);
        await expect(video(page)).toHaveJSProperty('paused', true);
        await expectTime(page, 30);

        await page.mouse.up();
        await waitForVideoToPlay(video(page));
        await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(30.5);
        expect(await getVideoCurrentTime(video(page))).toBeLessThan(40);
        await expect(page.locator('.fluid_button_pause')).toBeVisible();
    });

    test('dragging before the first play should set where the content starts after a preRoll', async ({ page }) => {
        await open(page, PRE_ROLL);

        await moveTo(page, progressBar(page), 0.2);
        await page.mouse.down();
        await moveTo(page, progressBar(page), 0.5);
        await page.mouse.up();
        await expectTime(page, 30);
        await expect(video(page)).toHaveJSProperty('paused', true);

        // The ad itself plays from its start
        await start(page, AD_DURATION);
        expect(await getVideoCurrentTime(video(page))).toBeLessThan(3);

        await expect(video(page)).toHaveJSProperty('duration', CONTENT_DURATION, { timeout: 15000 });
        await waitForVideoToPlay(video(page));
        // Content can start up to 2 seconds early after an ad (FP-531)
        await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(27.9);
        expect(await getVideoCurrentTime(video(page))).toBeLessThan(35);
    });
});

test.describe('dragging the volume bar', () => {
    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        await page.route('http://www.example.com/**', (route) => route.fulfill({ status: 200, body: '' }));
    });

    test('the volume should follow the mouse until it is released, and keep the video playing', async ({ page }) => {
        await open(page);
        await start(page);

        await moveTo(page, volumeBar(page), 0.8);
        await page.mouse.down();
        await moveTo(page, volumeBar(page), 0.3);
        await expectVolume(page, 0.3);
        await moveTo(page, volumeBar(page), 0.6);
        await expectVolume(page, 0.6);

        await page.mouse.up();
        await moveTo(page, volumeBar(page), 0.2);
        await expectVolume(page, 0.6);
        await expect(video(page)).toHaveJSProperty('paused', false);
    });

    test('dragging past the ends should mute and give full volume', async ({ page }) => {
        await open(page);

        await moveTo(page, volumeBar(page), 0.5);
        await page.mouse.down();
        await moveTo(page, volumeBar(page), -1);
        await expect(video(page)).toHaveJSProperty('volume', 0);
        await expect(video(page)).toHaveJSProperty('muted', true);
        await expect(muteButton(page)).toHaveClass(/fluid_button_mute/);

        await moveTo(page, volumeBar(page), 3);
        await expect(video(page)).toHaveJSProperty('volume', 1);
        await expect(video(page)).toHaveJSProperty('muted', false);
        await expect(muteButton(page)).toHaveClass(/fluid_button_volume/);
        await page.mouse.up();
        await expect(video(page)).toHaveJSProperty('volume', 1);
    });

    test('dragging a muted player should unmute it', async ({ page }) => {
        await open(page);
        await muteButton(page).click();
        await expect(video(page)).toHaveJSProperty('muted', true);

        await moveTo(page, volumeBar(page), 0.2);
        await page.mouse.down();
        await moveTo(page, volumeBar(page), 0.5);
        await page.mouse.up();

        await expectVolume(page, 0.5);
        await expect(video(page)).toHaveJSProperty('muted', false);
        await expect(muteButton(page)).toHaveClass(/fluid_button_volume/);
    });

    test('a volume chosen during an ad should also apply to the content after it', async ({ page }) => {
        await open(page, PRE_ROLL);
        await start(page, AD_DURATION);

        await moveTo(page, volumeBar(page), 0.8);
        await page.mouse.down();
        await moveTo(page, volumeBar(page), 0.4);
        await page.mouse.up();
        await expectVolume(page, 0.4);
        // Still the ad, and not paused by the drag
        await expect(video(page)).toHaveJSProperty('duration', AD_DURATION);
        await expect(video(page)).toHaveJSProperty('paused', false);

        await expect(video(page)).toHaveJSProperty('duration', CONTENT_DURATION, { timeout: 15000 });
        await waitForVideoToPlay(video(page));
        await expectVolume(page, 0.4);
    });
});
