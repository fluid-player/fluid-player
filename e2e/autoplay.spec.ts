import { test, expect, Page, ConsoleMessage, Route } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { setVideoCurrentTime, getVideoDuration } from './functions/video';

/**
 * Autoplay next video (FP-323). Each test names the acceptance criterion (AC) or reviewer finding it covers.
 * The fixture plays a local 3 s clip; the suggested feeds point at a local 20 s clip, so "the next video is playing"
 * can be told apart from a replay of the first one.
 *
 * Each test runs in a fresh browser context, so localStorage starts empty without clearing it by hand (clearing it in
 * an init script would also wipe it on reload and break the persistence test).
 */

const FEED_A = '/static/e2e/autoplay_feed_a.json';
const MAIN_CLIP = 'content_3s.webm';
const NEXT_CLIP = 'content_60s.webm';

type Event = { name: string; detail: Record<string, unknown> };

const toggle = (page: Page) => page.locator('.fluid_control_autoplay');
const overlay = (page: Page) => page.locator('.fluid_autoplay_overlay');
const grid = (page: Page) => page.locator('.suggested_tile_grid');
const video = (page: Page) => page.locator('video');
const seconds = (page: Page) => page.locator('.fluid_autoplay_seconds');
const events = (page: Page): Promise<Event[]> => page.evaluate(() => (window as any).autoPlayEvents);
const eventNames = async (page: Page) => (await events(page)).map((e) => e.name);
const eventDetail = async (page: Page, name: string) => (await events(page)).find((e) => e.name === name)?.detail;
/** The countdown text on screen when the countdown started (recorded by the fixture as the event fired). */
const shownAtStart = async (page: Page) =>
    ((await events(page)).find((e) => e.name === 'autoPlayCountdownStarted') as (Event & { shown?: string }) | undefined)?.shown;

/** Opens the fixture with optional config overrides and waits until the suggested feed has loaded. */
async function open(page: Page, overrides?: object, feedPath: string | null = FEED_A) {
    const feedLoaded = feedPath ? page.waitForResponse((r) => r.url().endsWith(feedPath)) : null;
    await page.goto('/autoplay_e2e.html' + (overrides ? '?cfg=' + encodeURIComponent(JSON.stringify(overrides)) : ''));
    await page.waitForFunction(() => {
        const v = document.querySelector('video') as HTMLVideoElement;
        return !!v && v.readyState >= 1 && isFinite(v.duration);
    });
    if (feedLoaded) {
        await feedLoaded;
        await page.waitForTimeout(100); // let the response handler store the parsed list
    }
}

async function play(page: Page) {
    await page.evaluate(() => {
        const v = document.querySelector('video') as HTMLVideoElement;
        v.muted = true;
        return v.play().catch(() => undefined);
    });
    await page.waitForFunction(() => !(document.querySelector('video') as HTMLVideoElement).paused);
}

/** Play, then seek to the final moment so the video ends and the end-of-video flow runs. */
async function playToEnd(page: Page) {
    await play(page);
    await setVideoCurrentTime(video(page), (await getVideoDuration(video(page))) - 0.3);
}

async function expectOverlayOpen(page: Page) {
    await expect(overlay(page)).toHaveClass(/fluid_autoplay_overlay_open/, { timeout: 10000 });
}

async function expectPlaying(page: Page, clip: string, timeout = 10000) {
    await page.waitForFunction((name) => {
        const v = document.querySelector('video') as HTMLVideoElement;
        return v.currentSrc.includes(name) && !v.paused;
    }, clip, { timeout });
}

const currentSrc = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.currentSrc);

/** Shows the control bar by moving the mouse over the player (also attaches the keyboard shortcuts). */
const hoverPlayer = (page: Page) => page.hover('.fluid_video_wrapper', { position: { x: 200, y: 100 } });

function collectConsole(page: Page) {
    const messages: ConsoleMessage[] = [];
    page.on('console', (m) => messages.push(m));
    return messages;
}

/** Serves a modified copy of feed A at `url`. */
async function routeFeed(page: Page, url: string, edit: (items: any[]) => any[]) {
    const items = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'test' + FEED_A), 'utf8'));
    await page.route('**' + url, (route: Route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(edit(items)) }));
}

const setPageHidden = (page: Page, hidden: boolean) => page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

test.describe('autoplay next video (FP-323)', () => {

    // ---------- Scenario 1: toggle ----------

    test('T01 toggle is on the control bar with switch semantics and its icon drawn (AC 1.1, 9, 10.3)', async ({ page }) => {
        await open(page);
        const t = toggle(page);

        await expect(page.locator('.fluid_controls_right .fluid_control_autoplay')).toHaveCount(1);
        await expect(t).toBeVisible();
        await expect(t).toHaveAttribute('role', 'switch');
        await expect(t).toHaveAttribute('aria-checked', 'true');
        await expect(t).toHaveAttribute('aria-label', 'Autoplay');
        await expect(t).toHaveAttribute('tabindex', '0');

        // The icon is really drawn: a 24px ::before box showing the autoplay SVG (webpack may inline it as a data URI).
        const icon = await t.evaluate((el) => {
            const s = getComputedStyle(el, '::before');
            return { content: s.content, width: s.width, height: s.height, image: s.backgroundImage };
        });
        expect(icon.content).not.toBe('none');
        expect([icon.width, icon.height]).toEqual(['24px', '24px']);
        const inlined = /base64,([^"]+)"/.exec(icon.image);
        if (inlined) {
            const svg = fs.readFileSync(path.resolve(process.cwd(), 'src/static/autoplay-toggle-on.svg'), 'utf8').trim();
            expect(Buffer.from(inlined[1], 'base64').toString('utf8').trim()).toBe(svg);
        } else {
            expect(icon.image).toContain('autoplay-toggle-on');
        }
    });

    test('T02 toggle is hidden and the FP-271 grid shows when the feature is disabled (AC 1.2, 6)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { enabled: false } } });
        await expect(toggle(page)).toBeHidden();
        await playToEnd(page);
        await expect(grid(page)).toBeVisible();
        await expect(overlay(page)).toHaveCount(0);
    });

    test('T03 enabled without a configUrl: toggle hidden and a console warning (AC 1.2, 1.3)', async ({ page }) => {
        const messages = collectConsole(page);
        await open(page, { suggestedVideos: { configUrl: '__delete__' } }, null);
        await expect(toggle(page)).toBeHidden();
        expect(messages.some((m) => m.type() === 'warning' && /suggestedVideos\.configUrl is not configured/.test(m.text()))).toBe(true);
    });

    test('T04 new viewer starts from defaultState (AC 1.4)', async ({ page }) => {
        await open(page);
        await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
        await open(page, { layoutControls: { autoPlayNextVideo: { defaultState: false } } });
        await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
    });

    test('T05 toggling persists the preference for a returning viewer (AC 1.5, 7.1, 7.2)', async ({ page }) => {
        await open(page);
        await hoverPlayer(page);
        await toggle(page).click();
        await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
        await expect(toggle(page)).toHaveAttribute('title', 'Autoplay is off');
        expect(await page.evaluate(() => localStorage.getItem('fluidAutoPlay'))).toBe('false');
        expect(await eventDetail(page, 'autoPlayToggled')).toEqual({ enabled: false });

        await open(page);
        await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
    });

    test('T06 persistentSettings.autoPlay false: not saved, back to defaultState on reload (AC 7.3)', async ({ page }) => {
        const cfg = { layoutControls: { persistentSettings: { autoPlay: false } } };
        await open(page, cfg);
        await hoverPlayer(page);
        await toggle(page).click();
        await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
        expect(await page.evaluate(() => localStorage.getItem('fluidAutoPlay'))).toBeNull();

        await open(page, cfg);
        await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
    });

    // ---------- Scenario 2: countdown ----------

    test('T07 at the end of the video the overlay replaces the grid, with focus and one announcement (AC 2.1, 2.2, 2.5, 9)', async ({ page }) => {
        await open(page);
        await playToEnd(page);
        await expectOverlayOpen(page);

        await expect(page.locator('.fluid_autoplay_uptitle')).toHaveText('Up next');
        await expect(page.locator('.fluid_autoplay_thumb img')).toHaveAttribute('src', '/static/media/thumbnails/suggested_01.jpg');
        await expect(page.locator('.fluid_autoplay_title')).toHaveText('Feed A video 1');
        await expect(seconds(page)).toHaveText(/^[1-3]$/);
        await expect(page.locator('.fluid_autoplay_cancel')).toBeVisible();
        await expect(page.locator('.fluid_autoplay_playnow')).toBeVisible();
        await expect(grid(page)).toBeHidden();
        await expect(page.locator('.fluid_autoplay_cancel')).toBeFocused();

        const live = page.locator('.fluid_autoplay_live');
        await expect(live).toHaveAttribute('aria-live', 'polite');
        await expect(live).toHaveText('Next video starts in 3 seconds. Cancel or play now.');
        await page.waitForTimeout(1200); // a tick has passed: still the single announcement, no per-second updates
        await expect(live).toHaveText('Next video starts in 3 seconds. Cancel or play now.');
    });

    test('T08 when the countdown ends the next video plays and its chained configUrl is loaded (AC 2.6, 2.7, events)', async ({ page }) => {
        const nextFeedRequested = page.waitForRequest((r) => r.url().includes('autoplay_feed_b.json'));
        await open(page);
        await playToEnd(page);
        await expectOverlayOpen(page);
        await expectPlaying(page, NEXT_CLIP);
        await nextFeedRequested;

        expect(await eventDetail(page, 'autoPlayCountdownStarted')).toEqual({ nextVideoId: 100, nextVideoTitle: 'Feed A video 1', duration: 3 });
        // Emitted on the next video's 'playing' event, which can land just after the element reports it is playing.
        await expect.poll(() => eventDetail(page, 'autoPlayCompleted')).toEqual({ nextVideoId: 100 });
        expect(await eventNames(page)).not.toContain('autoPlayCancelled');
        expect(await eventNames(page)).not.toContain('autoPlayPlayNow');
    });

    test('T09 countdown values follow the AC boundaries, minimum checked on the configured value (AC 2.3, 2.4)', async ({ page }) => {
        test.setTimeout(120000);
        const messages = collectConsole(page);
        const cases: { value: unknown; shows: string; warning: boolean; longNotice?: boolean }[] = [
            { value: '__delete__', shows: '5', warning: false },
            { value: 3, shows: '3', warning: false },
            { value: 3.5, shows: '4', warning: false },
            { value: 2.6, shows: '5', warning: true },
            { value: 2, shows: '5', warning: true },
            { value: 0, shows: '5', warning: true },
            { value: -4, shows: '5', warning: true },
            { value: 'five', shows: '5', warning: true },
            { value: null, shows: '5', warning: true },
            { value: 30, shows: '30', warning: false, longNotice: false },
            { value: 60, shows: '60', warning: false, longNotice: true },
        ];
        for (const c of cases) {
            messages.length = 0;
            await open(page, { layoutControls: { autoPlayNextVideo: { countdown: c.value } } });
            await playToEnd(page);
            await expectOverlayOpen(page);
            expect(await shownAtStart(page), `countdown ${JSON.stringify(c.value)}`).toBe(c.shows);
            const warned = messages.some((m) => m.type() === 'warning' && /countdown/.test(m.text()));
            expect(warned, `warning for countdown ${JSON.stringify(c.value)}`).toBe(c.warning);
            if (c.longNotice !== undefined) {
                expect(messages.some((m) => /unusually long/.test(m.text())), `notice for ${c.value}`).toBe(c.longNotice);
            }
        }
    });

    // ---------- Scenarios 3-5: Cancel, Play now, toggle off ----------

    test('T10 Cancel and Escape close the overlay and show the grid (AC 3.1, 3.2)', async ({ page }) => {
        for (const how of ['click', 'Escape']) {
            await open(page);
            await playToEnd(page);
            await expectOverlayOpen(page);
            if (how === 'click') {
                await page.locator('.fluid_autoplay_cancel').click();
            } else {
                await page.keyboard.press('Escape');
            }
            await expect(overlay(page)).toHaveCount(0);
            await expect(grid(page)).toBeVisible();
            const detail = await eventDetail(page, 'autoPlayCancelled');
            expect(detail, how).toEqual({ remainingSeconds: expect.any(Number) });
            expect(await currentSrc(page)).toContain(MAIN_CLIP);
        }
    });

    test('T11 Escape still cancels after a click on the overlay background (AC 3.1, 9)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await playToEnd(page);
        await expectOverlayOpen(page);
        await overlay(page).click({ position: { x: 6, y: 6 } });
        await page.keyboard.press('Escape');
        await expect(overlay(page)).toHaveCount(0);
        expect(await eventNames(page)).toContain('autoPlayCancelled');
    });

    test('T12 Play now starts the next video at once and only reports autoPlayPlayNow (AC 4.1, 11.4)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await playToEnd(page);
        await expectOverlayOpen(page);
        await page.locator('.fluid_autoplay_playnow').click();
        await expectPlaying(page, NEXT_CLIP);
        expect(await eventDetail(page, 'autoPlayPlayNow')).toEqual({ remainingSeconds: expect.any(Number) });
        expect(await eventNames(page)).not.toContain('autoPlayCompleted');
    });

    test('T13 toggling off during the countdown closes it, shows the grid and saves OFF (AC 5.1-5.3)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await playToEnd(page);
        await expectOverlayOpen(page);
        await toggle(page).click();
        await expect(overlay(page)).toHaveCount(0);
        await expect(grid(page)).toBeVisible();
        await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
        expect(await page.evaluate(() => localStorage.getItem('fluidAutoPlay'))).toBe('false');
        // autoPlayCancelled is reported for Cancel and Escape only.
        expect(await eventNames(page)).toEqual(['autoPlayCountdownStarted', 'autoPlayToggled']);
    });

    // ---------- Scenario 6: autoplay off ----------

    test('T14 with autoplay off the FP-271 grid shows and no countdown starts (AC 6)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { defaultState: false } } });
        await playToEnd(page);
        await expect(grid(page)).toBeVisible();
        await page.waitForTimeout(800);
        await expect(overlay(page)).toHaveCount(0);
        expect(await eventNames(page)).toEqual([]);
    });

    // ---------- Reviewer finding: replay during the countdown ----------

    test('T15 playing or seeking the ended video during the countdown cancels it, no jump to the next video', async ({ page }) => {
        // Play on the control bar.
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await playToEnd(page);
        await expectOverlayOpen(page);
        await page.locator('.fluid_control_playpause').click();
        await expect(overlay(page)).toHaveCount(0);
        await expectPlaying(page, MAIN_CLIP);
        await page.waitForTimeout(1500);
        expect(await eventNames(page)).not.toContain('autoPlayCompleted');
        expect(await currentSrc(page)).toContain(MAIN_CLIP);

        // Seeking back.
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await playToEnd(page);
        await expectOverlayOpen(page);
        await setVideoCurrentTime(video(page), 0.5);
        await expect(overlay(page)).toHaveCount(0);
        expect(await eventNames(page)).toEqual(['autoPlayCountdownStarted']);
    });

    // ---------- Scenario 2.8 / reviewer finding: short feed ----------

    test('T16 a feed with fewer than 12 items still starts the countdown (AC 2.8)', async ({ page }) => {
        await routeFeed(page, '/static/e2e/autoplay_feed_3.json', (items) => items.slice(0, 3));
        await open(page, { suggestedVideos: { configUrl: '/static/e2e/autoplay_feed_3.json' } }, '/static/e2e/autoplay_feed_3.json');
        await playToEnd(page);
        await expectOverlayOpen(page);
        await expect(page.locator('.fluid_autoplay_title')).toHaveText('Feed A video 1');
        await page.locator('.fluid_autoplay_playnow').click();
        await expectPlaying(page, NEXT_CLIP);
    });

    // ---------- Scenario 9: keyboard ----------

    test('T17 toggle keyboard: Space/Enter toggle it after Tab; after a mouse click the shortcuts work as usual (AC 9)', async ({ page }) => {
        // Mouse click on the toggle, then the player's shortcuts.
        await open(page);
        await play(page);
        await hoverPlayer(page);
        await toggle(page).click();
        await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');

        await page.keyboard.press('Space');
        await expect(video(page)).toHaveJSProperty('paused', true);
        await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');

        const muted = await video(page).evaluate((v: HTMLVideoElement) => v.muted);
        await page.keyboard.press('m');
        await expect(video(page)).toHaveJSProperty('muted', !muted);

        await setVideoCurrentTime(video(page), 2.5);
        await page.keyboard.press('ArrowLeft');
        await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(2);

        // Keyboard: Tab to the toggle, then Space and Enter toggle it and don't play/pause the video.
        await open(page);
        await hoverPlayer(page);
        let reached = false;
        for (let i = 0; i < 40 && !reached; i++) {
            await page.keyboard.press('Tab');
            reached = await toggle(page).evaluate((el) => el === document.activeElement);
        }
        expect(reached).toBe(true);
        // The first half saved OFF in this context, so compare with the starting state instead of assuming ON.
        const start = await toggle(page).getAttribute('aria-checked');
        const flipped = start === 'true' ? 'false' : 'true';
        await page.keyboard.press('Space');
        await expect(toggle(page)).toHaveAttribute('aria-checked', flipped);
        await page.keyboard.press('Enter');
        await expect(toggle(page)).toHaveAttribute('aria-checked', start!);
        await expect(video(page)).toHaveJSProperty('paused', true);
    });

    test('T18 overlay keyboard: Tab cycles Cancel and Play now, Enter activates (AC 9)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await playToEnd(page);
        await expectOverlayOpen(page);
        const cancel = page.locator('.fluid_autoplay_cancel');
        const playNow = page.locator('.fluid_autoplay_playnow');
        await expect(cancel).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(playNow).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(cancel).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(playNow).toBeFocused();
        await page.keyboard.press('Enter');
        await expectPlaying(page, NEXT_CLIP);
        expect(await eventNames(page)).toContain('autoPlayPlayNow');
    });

    // ---------- Scenario 8: tab visibility ----------

    test('T19 the countdown pauses while the page is hidden and resumes when visible (AC 8.1, 8.2)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 5 } } });
        await playToEnd(page);
        await expectOverlayOpen(page);
        await setPageHidden(page, true);
        const pausedAt = Number(await seconds(page).textContent());
        await page.waitForTimeout(2500);
        await expect(seconds(page)).toHaveText(String(pausedAt));
        await expect(overlay(page)).toBeVisible();

        await setPageHidden(page, false);
        await expect(seconds(page)).toHaveText(String(pausedAt - 1), { timeout: 2500 });
        await expectPlaying(page, NEXT_CLIP);
    });

    test('T19b a countdown that starts on a hidden page waits for the viewer to return', async ({ page }) => {
        await open(page);
        await play(page);
        await setPageHidden(page, true);
        await setVideoCurrentTime(video(page), (await getVideoDuration(video(page))) - 0.3);
        await expectOverlayOpen(page);
        await page.waitForTimeout(2000);
        await expect(seconds(page)).toHaveText('3');
        await setPageHidden(page, false);
        await expect(seconds(page)).toHaveText('2', { timeout: 2500 });
    });

    // ---------- Scenario 11: errors ----------

    test('T20 a broken next video is skipped; when all fail the end state shows with a warning (AC 11.1)', async ({ page }) => {
        // First item broken: the second one plays.
        await routeFeed(page, '/static/e2e/autoplay_feed_first_broken.json', (items) => {
            items[0].sources[0].url = '/static/e2e/missing_clip.webm';
            return items;
        });
        await open(page, { suggestedVideos: { configUrl: '/static/e2e/autoplay_feed_first_broken.json' } }, '/static/e2e/autoplay_feed_first_broken.json');
        await playToEnd(page);
        await expectOverlayOpen(page);
        await expectPlaying(page, NEXT_CLIP);

        // Every item broken: back to the end state, one console warning.
        const messages = collectConsole(page);
        await routeFeed(page, '/static/e2e/autoplay_feed_all_broken.json', (items) =>
            items.map((item, i) => ({ ...item, sources: [{ ...item.sources[0], url: `/static/e2e/missing_${i}.webm` }] })));
        await open(page, { suggestedVideos: { configUrl: '/static/e2e/autoplay_feed_all_broken.json' } }, '/static/e2e/autoplay_feed_all_broken.json');
        await playToEnd(page);
        await expectOverlayOpen(page);
        await expect.poll(() => messages.find((m) => /All suggested videos failed/.test(m.text()))?.type(), { timeout: 20000 }).toBe('warning');
        await expect(grid(page)).toBeVisible();
    });

    test('T21 when the chained refresh fails, the next video still plays and the next end retries it (AC 11.7)', async ({ page }) => {
        let refreshAvailable = false;
        let retries = 0;
        await routeFeed(page, '/static/e2e/autoplay_feed_flaky_start.json', (items) =>
            items.map((item) => ({ ...item, configUrl: '/static/e2e/autoplay_feed_flaky.json' })));
        const feedB = fs.readFileSync(path.resolve(process.cwd(), 'test/static/e2e/autoplay_feed_b.json'), 'utf8');
        await page.route('**/static/e2e/autoplay_feed_flaky.json', (route) => {
            if (!refreshAvailable) {
                return route.fulfill({ status: 404, body: 'Not found' });
            }
            retries++;
            return route.fulfill({ status: 200, contentType: 'application/json', body: feedB });
        });

        await open(page, { suggestedVideos: { configUrl: '/static/e2e/autoplay_feed_flaky_start.json' } }, '/static/e2e/autoplay_feed_flaky_start.json');
        await playToEnd(page);
        await expectOverlayOpen(page);
        await expectPlaying(page, NEXT_CLIP); // the refresh failed, the next video plays anyway
        await page.waitForTimeout(500);

        refreshAvailable = true;
        await setVideoCurrentTime(video(page), (await getVideoDuration(video(page))) - 0.3);
        await expectOverlayOpen(page);
        await expect(page.locator('.fluid_autoplay_title')).toHaveText('Feed B video 1');
        expect(retries).toBeGreaterThanOrEqual(1);
    });

    test('T22 when the retry fails too, there is no countdown and the end state shows (AC 11.5)', async ({ page }) => {
        await routeFeed(page, '/static/e2e/autoplay_feed_dead_start.json', (items) =>
            items.map((item) => ({ ...item, configUrl: '/static/e2e/autoplay_feed_dead.json' })));
        let requests = 0;
        await page.route('**/static/e2e/autoplay_feed_dead.json', (route) => { requests++; return route.fulfill({ status: 404, body: 'Not found' }); });

        await open(page, { suggestedVideos: { configUrl: '/static/e2e/autoplay_feed_dead_start.json' } }, '/static/e2e/autoplay_feed_dead_start.json');
        await playToEnd(page);
        await expectOverlayOpen(page);
        await expectPlaying(page, NEXT_CLIP);
        await page.waitForTimeout(500);

        const before = requests;
        await setVideoCurrentTime(video(page), (await getVideoDuration(video(page))) - 0.3);
        await expect.poll(() => requests).toBeGreaterThan(before);
        await expect(grid(page)).toBeVisible();
        await expect(overlay(page)).toHaveCount(0);
    });

    test('T23 a next video without title or thumbnail shows the placeholders (AC 11.6)', async ({ page }) => {
        const messages = collectConsole(page);
        await routeFeed(page, '/static/e2e/autoplay_feed_missing.json', (items) => {
            delete items[0].title;
            delete items[0].thumbnailUrl;
            return items;
        });
        await open(page, { suggestedVideos: { configUrl: '/static/e2e/autoplay_feed_missing.json' } }, '/static/e2e/autoplay_feed_missing.json');
        await playToEnd(page);
        await expectOverlayOpen(page);
        await expect(page.locator('.fluid_autoplay_title')).toHaveText('Next video');
        await expect(page.locator('.fluid_autoplay_thumb img')).toHaveCount(0);
        expect(messages.filter((m) => m.type() === 'warning' && /Next suggested video has no/.test(m.text()))).toHaveLength(2);
    });

    test('T24 an empty queue is a normal end: no countdown and no autoplay warning (AC 11.8)', async ({ page }) => {
        const messages = collectConsole(page);
        await page.route('**/static/e2e/autoplay_feed_empty.json', (route) =>
            route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
        await open(page, { suggestedVideos: { configUrl: '/static/e2e/autoplay_feed_empty.json' } }, '/static/e2e/autoplay_feed_empty.json');
        await playToEnd(page);
        await page.waitForTimeout(1500);
        await expect(overlay(page)).toHaveCount(0);
        // Only the player's own warnings count (Firefox adds an unrelated deprecation warning about fullscreen events).
        expect(messages.filter((m) => m.type() === 'warning' && /FP_WARNING|autoplay|suggested/i.test(m.text())).map((m) => m.text())).toEqual([]);
    });

    test('T25 destroying the player during the countdown stops it (AC 11.2)', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await open(page);
        await playToEnd(page);
        await expectOverlayOpen(page);

        const nextClipRequests: string[] = [];
        page.on('request', (r) => { if (r.url().includes(NEXT_CLIP)) nextClipRequests.push(r.url()); });
        await page.evaluate(() => (window as any).autoplayPlayer.destroy());
        await page.waitForTimeout(4000); // longer than the 3 s countdown

        expect(nextClipRequests).toEqual([]);
        expect(errors).toEqual([]);
        expect(await eventNames(page)).not.toContain('autoPlayCompleted');
    });

    // ---------- Scenario 9 / 10: motion and layout ----------

    test('T26 with reduced motion the overlay has no transition and the timer still runs (AC 9)', async ({ page }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await open(page);
        await playToEnd(page);
        await expectOverlayOpen(page);
        expect(await overlay(page).evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
        await expect(seconds(page)).toHaveText('2', { timeout: 2500 });
    });

    test('T27 on a 358x220 player the overlay fits inside the player and keeps the control bar usable (AC 10.1)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await page.evaluate(() => {
            const wrapper = document.querySelector('.fluid_video_wrapper') as HTMLElement;
            wrapper.style.width = '358px';
            wrapper.style.height = '220px';
        });
        await playToEnd(page);
        await expectOverlayOpen(page);

        const fit = await page.evaluate(() => {
            const o = document.querySelector('.fluid_autoplay_overlay')!.getBoundingClientRect();
            const p = document.querySelector('.fluid_autoplay_panel')!.getBoundingClientRect();
            const thumb = document.querySelector('.fluid_autoplay_thumb') as HTMLElement;
            return { fits: p.top >= o.top - 1 && p.bottom <= o.bottom + 1, thumbShown: getComputedStyle(thumb).display !== 'none' };
        });
        expect(fit).toEqual({ fits: true, thumbShown: false });

        // The toggle is above the overlay and can be clicked (Scenario 5).
        const box = (await toggle(page).boundingBox())!;
        const onTop = await page.evaluate(([x, y]) => {
            const hit = document.elementFromPoint(x, y);
            return !!hit && !!hit.closest('.fluid_control_autoplay');
        }, [box.x + box.width / 2, box.y + box.height / 2]);
        expect(onTop).toBe(true);
    });

    // ---------- Independent QA findings ----------

    test('T28 after a post-roll ad the countdown starts once: one event, one overlay, one announcement (AC 2.1, 9)', async ({ page }) => {
        await open(page, { vastOptions: { adList: [{ roll: 'postRoll', vastTag: '/static/e2e/autoplay_postroll.xml' }] } });
        await page.evaluate(() => {
            const w = window as any;
            w.overlaysInserted = 0;
            w.announcements = [];
            new MutationObserver((records) => {
                records.forEach((r) => r.addedNodes.forEach((n) => {
                    if (n instanceof HTMLElement && n.classList.contains('fluid_autoplay_overlay')) { w.overlaysInserted += 1; }
                }));
                const live = document.querySelector('.fluid_autoplay_live');
                if (live && live.textContent && w.announcements[w.announcements.length - 1] !== live.textContent) {
                    w.announcements.push(live.textContent);
                }
            }).observe(document.body, { subtree: true, childList: true, characterData: true });
        });
        // Play the 3 s clip through (seeking to the very end can skip a post-roll, as on master), then the 3 s ad.
        const started = Date.now();
        await play(page);
        await expectOverlayOpen(page);
        expect(Date.now() - started).toBeGreaterThan(5000);
        await page.waitForTimeout(1000);
        expect((await eventNames(page)).filter((n) => n === 'autoPlayCountdownStarted')).toHaveLength(1);
        expect(await page.evaluate(() => (window as any).overlaysInserted)).toBe(1);
        expect(await page.evaluate(() => (window as any).announcements)).toHaveLength(1);
        await expectPlaying(page, NEXT_CLIP);
        await expect.poll(async () => (await eventNames(page)).filter((n) => n === 'autoPlayCompleted')).toHaveLength(1);
        await page.waitForTimeout(500);
        expect((await eventNames(page)).filter((n) => n === 'autoPlayCompleted')).toHaveLength(1);
    });

    test('T29 when every next video fails, the original video is back in its end state and Play replays it (AC 11.1, 2.7)', async ({ page }) => {
        const refreshes: string[] = [];
        page.on('request', (r) => { if (/after_broken_/.test(r.url())) { refreshes.push(r.url()); } });
        const messages = collectConsole(page);
        const feed = '/static/e2e/autoplay_feed_every_broken.json';
        await routeFeed(page, feed, (items) => items.map((item, i) => ({
            ...item,
            sources: [{ ...item.sources[0], url: `/static/e2e/missing_${i}.webm` }],
            configUrl: `/static/e2e/after_broken_${i}.json`,
        })));
        await open(page, { suggestedVideos: { configUrl: feed } }, feed);
        await playToEnd(page);
        await expectOverlayOpen(page);
        await expect.poll(() => messages.find((m) => /All suggested videos failed/.test(m.text()))?.type(), { timeout: 20000 }).toBe('warning');
        await expect(grid(page)).toBeVisible();
        // The end state of the original video, as on master.
        expect(await currentSrc(page)).toContain(MAIN_CLIP);
        // autoPlayCompleted means "the next video starts" (Event API table): nothing started, so it never fires.
        expect(await eventNames(page)).not.toContain('autoPlayCompleted');
        // A video that never played doesn't refresh the suggested list (AC 2.7: "when the next video starts playing").
        expect(refreshes).toEqual([]);
        // Play replays the original video without errors (the 404s above are the browser's own network log).
        const beforePlay = messages.length;
        await hoverPlayer(page);
        await page.locator('.fluid_control_playpause').click();
        await expectPlaying(page, MAIN_CLIP);
        await expect(grid(page)).toBeHidden();
        expect(messages.slice(beforePlay).filter((m) => m.type() === 'error').map((m) => m.text())).toEqual([]);
    });

    test('T30 a broken next video is skipped quickly and only the video that plays refreshes the list (AC 11.1, 2.7)', async ({ page }) => {
        const refreshes: string[] = [];
        page.on('request', (r) => { if (/autoplay_feed_b\.json|after_broken_/.test(r.url())) { refreshes.push(r.url()); } });
        const feed = '/static/e2e/autoplay_feed_first_two_broken.json';
        await routeFeed(page, feed, (items) => {
            [0, 1].forEach((i) => {
                items[i].sources[0].url = `/static/e2e/missing_${i}.webm`;
                items[i].configUrl = `/static/e2e/after_broken_${i}.json`;
            });
            return items;
        });
        await open(page, { suggestedVideos: { configUrl: feed } }, feed);
        await playToEnd(page);
        await expectOverlayOpen(page);
        await page.waitForFunction(() => (window as any).autoPlayEvents.some((e: { name: string }) => e.name === 'autoPlayCompleted'));
        await expectPlaying(page, NEXT_CLIP, 5000);
        // Fired once, for the item that started (the third), after it started.
        expect((await eventNames(page)).filter((n) => n === 'autoPlayCompleted')).toHaveLength(1);
        expect((await eventDetail(page, 'autoPlayCompleted'))?.nextVideoId).toBe(102);
        expect(refreshes.some((u) => /after_broken_/.test(u))).toBe(false);
        expect(refreshes.some((u) => /autoplay_feed_b\.json/.test(u))).toBe(true);
    });

    test('T31 Escape and Tab typed elsewhere on the page are left alone (AC 3.1, 9)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await page.evaluate(() => {
            const input = document.createElement('input');
            input.id = 'site-search';
            document.body.insertBefore(input, document.body.firstChild);
        });
        await playToEnd(page);
        await expectOverlayOpen(page);
        await page.mouse.move(5, 5); // pointer away from the player
        await page.locator('#site-search').focus();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Tab');
        await expect(overlay(page)).toHaveCount(1);
        expect(await eventNames(page)).not.toContain('autoPlayCancelled');
        expect(await page.evaluate(() => !!document.activeElement && !!document.activeElement.closest('.fluid_autoplay_overlay'))).toBe(false);
        // Back in the player, Escape cancels.
        await page.locator('.fluid_autoplay_playnow').focus();
        await page.keyboard.press('Escape');
        await expect(overlay(page)).toHaveCount(0);
        expect(await eventNames(page)).toContain('autoPlayCancelled');
    });

    test('T32 a fractional countdown is used as configured (AC 2.4)', async ({ page }) => {
        const messages = collectConsole(page);
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 3.5 } } });
        await playToEnd(page);
        await expectOverlayOpen(page);
        expect(await shownAtStart(page)).toBe('4');
        expect((await eventDetail(page, 'autoPlayCountdownStarted'))?.duration).toBe(3.5);
        // The countdown ends when the overlay closes (autoPlayCompleted waits for the next video to play).
        const closedAt = await page.evaluate(() => new Promise<number>((resolve) => {
            const check = () => (document.querySelector('.fluid_autoplay_overlay') ? requestAnimationFrame(check) : resolve(performance.now()));
            check();
        }));
        const startedAt = (await page.evaluate(() => (window as any).autoPlayEvents)).find((e: Event & { time: number }) => e.name === 'autoPlayCountdownStarted').time;
        const elapsed = closedAt - startedAt;
        expect(elapsed).toBeGreaterThan(3300);
        expect(elapsed).toBeLessThan(3800);
        expect(messages.some((m) => /countdown/.test(m.text()) && /round/i.test(m.text()))).toBe(false);
    });
    test('T33 autoPlayCompleted fires when the next video starts playing, not when the countdown ends (Event API)', async ({ page }) => {
        await open(page);
        await page.evaluate(() => {
            const v = document.querySelector('video') as HTMLVideoElement;
            (window as any).firstPlayingAfterSwitch = null;
            v.addEventListener('playing', () => {
                const w = window as any;
                if (!w.firstPlayingAfterSwitch && /content_60s/.test(v.currentSrc)) { w.firstPlayingAfterSwitch = performance.now(); }
            });
        });
        await playToEnd(page);
        await expectOverlayOpen(page);
        await expectPlaying(page, NEXT_CLIP);
        await page.waitForFunction(() => (window as any).autoPlayEvents.some((e: { name: string }) => e.name === 'autoPlayCompleted'));
        const completed = (await events(page)).find((e) => e.name === 'autoPlayCompleted') as Event & { time: number };
        const playingAt = await page.evaluate(() => (window as any).firstPlayingAfterSwitch);
        expect(completed.time).toBeGreaterThanOrEqual(playingAt);
        expect((completed.detail as { nextVideoId: number }).nextVideoId).toBe(100);
    });

    for (const size of [{ w: 260, h: 146 }, { w: 300, h: 169 }]) {
        test(`T34 on a ${size.w}x${size.h} player Cancel and Play now stay clear of the control bar and clickable (AC 10.1)`, async ({ page }) => {
            await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 30 } } });
            await page.evaluate(([w, h]) => {
                const wrapper = document.querySelector('.fluid_video_wrapper') as HTMLElement;
                wrapper.style.width = `${w}px`;
                wrapper.style.height = `${h}px`;
            }, [size.w, size.h]);
            await playToEnd(page);
            await expectOverlayOpen(page);
            const layout = await page.evaluate(() => {
                const bar = document.querySelector('.fluid_controls_container')!.getBoundingClientRect();
                const overlayBox = document.querySelector('.fluid_autoplay_overlay')!.getBoundingClientRect();
                return ['.fluid_autoplay_cancel', '.fluid_autoplay_playnow', '.fluid_autoplay_timer'].map((sel) => {
                    const r = document.querySelector(sel)!.getBoundingClientRect();
                    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                    return {
                        sel,
                        visible: r.width > 0 && r.height > 0,
                        aboveBar: r.bottom <= bar.top + 1,
                        insideOverlay: r.top >= overlayBox.top - 1 && r.bottom <= overlayBox.bottom + 1,
                        onTop: !!hit && !!hit.closest(sel),
                    };
                });
            });
            for (const item of layout) {
                expect(item, item.sel).toEqual({ sel: item.sel, visible: true, aboveBar: true, insideOverlay: true, onTop: true });
            }
            await page.locator('.fluid_autoplay_playnow').click();
            await expectPlaying(page, NEXT_CLIP);
        });
    }

    test('T35 the overlay thumbnail and buttons have square corners like the player', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await playToEnd(page);
        await expectOverlayOpen(page);
        const radii = await page.evaluate(() => ['.fluid_autoplay_thumb', '.fluid_autoplay_cancel', '.fluid_autoplay_playnow']
            .map((sel) => getComputedStyle(document.querySelector(sel)!).borderTopLeftRadius));
        expect(radii).toEqual(['0px', '0px', '0px']);
    });

    /**
     * Post-roll ads (AC 2.1, 6.1): the countdown or the grid only comes once the post-roll has finished or failed
     * and the main video is back in its end state. Each test plays the clip through, because seeking to the very
     * end can skip a post-roll, as on master.
     */
    async function expectOneCountdownThatStays(page: Page) {
        await expectOverlayOpen(page);
        await page.waitForTimeout(1500); // the overlay must not be closed by the main video coming back
        await expect(overlay(page)).toHaveClass(/fluid_autoplay_overlay_open/);
        expect((await eventNames(page)).filter((n) => n === 'autoPlayCountdownStarted')).toHaveLength(1);
        await expectPlaying(page, NEXT_CLIP, 15000);
        await expect.poll(async () => (await eventNames(page)).filter((n) => n === 'autoPlayCompleted')).toHaveLength(1);
    }

    test('T36 a VPAID post-roll plays to its end before the countdown starts (AC 2.1)', async ({ page }) => {
        await open(page, { vastOptions: { allowVPAID: true, adList: [{ roll: 'postRoll', vastTag: '/static/e2e/vpaid_lifecycle.xml' }] } });
        await play(page);
        // The creative starts, then sends AdStopped about 1.5 s later: no countdown while it runs.
        await page.waitForFunction(() => !!document.querySelector('.fluid_vpaid_iframe, .fluid_vpaid_slot'), null, { timeout: 15000 });
        await page.waitForTimeout(800);
        expect(await eventNames(page)).not.toContain('autoPlayCountdownStarted');
        await expectOneCountdownThatStays(page);
    });

    test('T37 a VPAID post-roll that fails still leads to the countdown, once (AC 2.1, 11)', async ({ page }) => {
        await open(page, { vastOptions: { allowVPAID: true, adList: [{ roll: 'postRoll', vastTag: '/static/e2e/vpaid_lifecycle_error.xml' }] } });
        await play(page);
        await expectOneCountdownThatStays(page);
    });

    test('T38 a VAST post-roll whose main video reloads slowly: the countdown waits for the main video (AC 2.1)', async ({ page }) => {
        let mainRequests = 0;
        await page.route(/content_3s\.webm/, async (route) => {
            mainRequests += 1;
            if (mainRequests > 1) { await new Promise((r) => setTimeout(r, 2500)); } // the reload after the ad
            await route.continue();
        });
        await open(page, { vastOptions: { adList: [{ roll: 'postRoll', vastTag: '/static/e2e/autoplay_postroll.xml' }] } });
        await play(page);
        await expectOneCountdownThatStays(page);
    });

    test('T39 a post-roll whose VAST fails to load still leads to the countdown, once (AC 2.1, 11)', async ({ page }) => {
        await open(page, { vastOptions: { adList: [{ roll: 'postRoll', vastTag: '/static/e2e/missing_postroll.xml' }] } });
        await play(page);
        await expectOneCountdownThatStays(page);
    });

    test('T40 with autoplay off, the grid shows after a VPAID post-roll, not over it (AC 6.1, regression 7)', async ({ page }) => {
        await open(page, {
            layoutControls: { autoPlayNextVideo: { defaultState: false } },
            vastOptions: { allowVPAID: true, adList: [{ roll: 'postRoll', vastTag: '/static/e2e/vpaid_lifecycle.xml' }] },
        });
        await play(page);
        await page.waitForFunction(() => !!document.querySelector('.fluid_vpaid_iframe, .fluid_vpaid_slot'), null, { timeout: 15000 });
        await page.waitForTimeout(800);
        await expect(grid(page)).not.toBeVisible();
        await expect(grid(page)).toBeVisible({ timeout: 10000 });
        expect(await currentSrc(page)).toContain(MAIN_CLIP);
    });

    test('T41 focus stays in a page field the viewer is typing in when the countdown opens (AC 9)', async ({ page }) => {
        await open(page, { layoutControls: { autoPlayNextVideo: { countdown: 10 } } });
        await page.evaluate(() => {
            const field = document.createElement('textarea');
            field.id = 'comment';
            document.body.appendChild(field);
        });
        await play(page);
        await page.locator('#comment').click();
        await setVideoCurrentTime(video(page), (await getVideoDuration(video(page))) - 0.3);
        await expectOverlayOpen(page);
        await page.keyboard.type('still typing here');
        expect(await page.evaluate(() => document.activeElement && document.activeElement.id)).toBe('comment');
        expect(await page.locator('#comment').inputValue()).toBe('still typing here');
        await expect(overlay(page)).toHaveClass(/fluid_autoplay_overlay_open/);
        expect(await eventNames(page)).not.toContain('autoPlayCancelled');
    });
});
