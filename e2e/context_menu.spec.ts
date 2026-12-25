import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

const LINKS = [
    { label: 'Documentation', href: '/static/media/poster.jpg' },
    { label: 'Contact', href: '/static/media/logo.png' },
];

/**
 * layoutControls.contextMenu: the player's own right-click menu
 */
test.describe('context menu', () => {

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        // Keep ad tracking and landing pages off the network
        await page.context().route('http://www.example.com/**', (route) => route.fulfill({ status: 200, body: '' }));
    });

    test('should open at the mouse instead of the menu of the browser, without starting the video', async ({ page }) => {
        await openPlayer(page);
        await page.evaluate(() => document.addEventListener('contextmenu', (event) => {
            (window as any).browserMenuPrevented = event.defaultPrevented;
        }));
        await expect(menu(page)).toBeHidden();

        await openMenu(page, { x: 200, y: 100 });
        expect(await page.evaluate(() => (window as any).browserMenuPrevented)).toBe(true);
        await expectItems(page, ['Play', 'Mute', 'Fullscreen', /^Fluid Player \d/]);

        // A second right click moves the menu
        await openMenu(page, { x: 500, y: 150 });
        expect(await isPaused(page)).toBe(true);
    });

    test('should open at the mouse when the page is scrolled', async ({ page }) => {
        await openPlayer(page);
        await page.evaluate(() => {
            document.body.style.height = '3000px';
            window.scrollTo(0, 60);
        });

        await openMenu(page, { x: 200, y: 100 });
    });

    test('should close when clicking outside the player', async ({ page }) => {
        await openPlayer(page);
        await openMenu(page);

        await page.mouse.click(1100, 600);
        await expect(menu(page)).toBeHidden();
        expect(await isPaused(page)).toBe(true);
    });

    test('should play and pause the video, and name the action that comes next', async ({ page }) => {
        await openPlayer(page);

        await choose(page, 'Play');
        await expect(menu(page)).toBeHidden();
        await playPastBuffering(page);

        await choose(page, 'Pause');
        await expect.poll(() => isPaused(page)).toBe(true);
        await expect(item(page, 'Play')).toHaveCount(1);
    });

    test('should mute and unmute the video, back to the volume from before', async ({ page }) => {
        await openPlayer(page);
        await page.evaluate(() => (window as any).instance.setVolume(0.5));
        await expect.poll(() => volume(page)).toEqual({ muted: false, volume: 0.5 });

        await choose(page, 'Mute');
        await expect.poll(() => volume(page)).toEqual({ muted: true, volume: 0 });

        await choose(page, 'Unmute');
        await expect.poll(() => volume(page)).toEqual({ muted: false, volume: 0.5 });
        await expect(item(page, 'Mute')).toHaveCount(1);
    });

    test('should enter and exit fullscreen, and still open at the mouse there', async ({ page }) => {
        await openPlayer(page);

        await choose(page, 'Fullscreen');
        await expect.poll(() => isFullscreen(page)).toBe(true);
        await expect.poll(async () => (await video(page).boundingBox())!.width).toBeGreaterThan(800);

        // Outside of the normal size of the player
        await openMenu(page, { x: 900, y: 200 });
        await item(page, 'Exit Fullscreen').click();
        await expect.poll(() => isFullscreen(page)).toBe(false);
        await expect(item(page, 'Fullscreen')).toHaveCount(1);
    });

    test('should follow what the viewer does with the control bar', async ({ page }) => {
        await openPlayer(page);

        await page.locator('.fluid_control_playpause').click();
        await waitForVideoToPlay(video(page));
        await page.locator('.fluid_control_mute').click();
        await openMenu(page);
        await expectItems(page, ['Pause', 'Unmute', 'Fullscreen', /^Fluid Player \d/]);
    });

    test('links: should show them first, keep them there during playback, and open them in a new tab', async ({ page }) => {
        await openPlayer(page, { menu: { links: LINKS } });
        await openMenu(page);
        await expectItems(page, ['Documentation', 'Contact', 'Play', 'Mute', 'Fullscreen', /^Fluid Player \d/]);
        await item(page, 'Play').click();
        await waitForVideoToPlay(video(page));

        // Playing used to replace the label of the first link (FP-133)
        await openMenu(page);
        await expectItems(page, ['Documentation', 'Contact', 'Pause', 'Mute', 'Fullscreen', /^Fluid Player \d/]);

        const popup = page.waitForEvent('popup');
        await item(page, 'Contact').click();
        await expect(await popup).toHaveURL(/\/static\/media\/logo\.png$/);
        await expect(menu(page)).toBeHidden();
        expect(await isPaused(page)).toBe(false);
    });

    test('controls: false should only show the links and the version, and not break the player', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await openPlayer(page, { menu: { controls: false, links: LINKS } });

        await page.locator('.fluid_control_playpause').click();
        await waitForVideoToPlay(video(page));
        await page.locator('.fluid_control_mute').click();
        await page.locator('.fluid_control_fullscreen').click();
        await expect.poll(() => isFullscreen(page)).toBe(true);
        await page.locator('.fluid_control_playpause').click();
        await expect.poll(() => isPaused(page)).toBe(true);

        await openMenu(page);
        await expectItems(page, ['Documentation', 'Contact', /^Fluid Player \d/]);
        expect(errors).toEqual([]);
    });

    test('captions: should translate every action', async ({ page }) => {
        await openPlayer(page, {
            captions: {
                play: 'Afspelen',
                pause: 'Pauzeren',
                mute: 'Dempen',
                unmute: 'Geluid aan',
                fullscreen: 'Volledig scherm',
                exitFullscreen: 'Volledig scherm sluiten',
            },
        });
        await openMenu(page);
        await expectItems(page, ['Afspelen', 'Dempen', 'Volledig scherm', /^Fluid Player \d/]);

        await item(page, 'Afspelen').click();
        await waitForVideoToPlay(video(page));
        await choose(page, 'Dempen');
        await choose(page, 'Volledig scherm');
        await expect.poll(() => isFullscreen(page)).toBe(true);
        await openMenu(page);
        await expectItems(page, ['Pauzeren', 'Geluid aan', 'Volledig scherm sluiten', /^Fluid Player \d/]);
    });

    test('linear ad: should start, mute, pause and resume the ad with its tracking, without opening the landing page', async ({ page, context }) => {
        const hits = trackHits(page);
        await openPlayer(page, { ads: [{ roll: 'preRoll' }] });

        await choose(page, 'Play');
        await expect.poll(() => currentFile(page), { timeout: 10000 }).toBe('ad_5s.mp4');
        await playPastBuffering(page);

        await choose(page, 'Mute');
        await expect.poll(() => hits.filter((hit) => hit === 'mute')).toHaveLength(1);

        await choose(page, 'Pause');
        await expect.poll(() => isPaused(page)).toBe(true);
        await expect.poll(() => hits.filter((hit) => hit === 'pause')).toHaveLength(1);
        const pausedAt = await getVideoCurrentTime(video(page));

        await choose(page, 'Play');
        await expect.poll(() => hits.filter((hit) => hit === 'resume')).toHaveLength(1);
        await expect.poll(() => getVideoCurrentTime(video(page))).toBeGreaterThan(pausedAt);
        expect(await currentFile(page)).toBe('ad_5s.mp4');

        expect(context.pages()).toHaveLength(1);
        expect(hits).not.toContain('click-tracking');
    });

    test('overlay ad: should open on top of the ad, and pause the content without a click on the ad', async ({ page, context }) => {
        await openPlayer(page, { ads: [{ roll: 'preRoll', vastTag: '/static/vast_nonlinear_e2e.xml' }] });
        await page.locator('.fluid_control_playpause').click();
        const overlay = page.locator('.fluid_nonLinear_ad');
        await expect(overlay).toBeVisible();
        await waitForVideoToPlay(video(page));

        await overlay.click({ button: 'right', position: { x: 100, y: 10 } });
        await expect(menu(page)).toBeVisible();
        // Playwright only clicks when nothing covers the item
        await item(page, 'Pause').click();

        await expect.poll(() => isPaused(page)).toBe(true);
        await expect(overlay).toBeVisible();
        expect(context.pages()).toHaveLength(1);
    });
});

type Options = { menu?: object, captions?: object, ads?: object[] };

const video = (page: Page) => page.locator('video');
const menu = (page: Page) => page.locator('.fluid_context_menu');
const item = (page: Page, label: string) => menu(page).getByText(label, { exact: true });
const isPaused = (page: Page) => page.evaluate(() => document.querySelector('video')!.paused);
const isFullscreen = (page: Page) => page.evaluate(() => document.fullscreenElement !== null);
const currentFile = (page: Page) => page.evaluate(() => document.querySelector('video')!.currentSrc.split('/').pop());
const volume = (page: Page) => page.evaluate(() => {
    const { muted, volume } = document.querySelector('video')!;
    return { muted, volume };
});

async function openPlayer(page: Page, options: Options = {}) {
    const params = new URLSearchParams(Object.entries(options).map(([name, value]) => [name, JSON.stringify(value)]));
    await page.goto(`/context_menu.html?${params}`);
    await page.waitForFunction(() => document.querySelector('video')!.readyState >= 1);
}

/** Right click the video, and check that the menu opens at the mouse */
async function openMenu(page: Page, position = { x: 200, y: 100 }) {
    const videoBox = (await video(page).boundingBox())!;
    const mouse = { x: videoBox.x + position.x, y: videoBox.y + position.y };
    await page.mouse.click(mouse.x, mouse.y, { button: 'right' });
    await expect(menu(page)).toBeVisible();

    const menuBox = (await menu(page).boundingBox())!;
    expect(Math.abs(menuBox.x - mouse.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(menuBox.y - mouse.y)).toBeLessThanOrEqual(1);
}

async function choose(page: Page, label: string) {
    await openMenu(page);
    await item(page, label).click();
}

/** The controls and the menu don't notice a pause within a second after the video buffers, so play a bit longer than that */
const playPastBuffering = (page: Page) =>
    expect.poll(() => getVideoCurrentTime(video(page)), { timeout: 10000 }).toBeGreaterThan(1.2);

const expectItems = (page: Page, items: (string | RegExp)[]) =>
    expect(menu(page).locator('li')).toHaveText(items);

/** Collect the names of the tracking URLs that are requested */
function trackHits(page: Page): string[] {
    const hits: string[] = [];
    page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.hostname === 'www.example.com') {
            hits.push(url.pathname.slice(1));
        }
    });
    return hits;
}
