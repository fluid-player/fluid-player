import { test, expect, Page, Request, ConsoleMessage } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { setVideoCurrentTime, getVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * Chapters on the progress bar (layoutControls.chapters), from a WebVTT file or a list.
 * Page: test/html/e2e/chapters_e2e.tpl.html, 60 s video, chapters Intro 0-15, Part one 15-30, Part two 30-45,
 * Credits 45-60. Each data variant is picked with ?case=.
 */

const DURATION = 60;
const FIXTURE_CHAPTERS = [
    { index: 0, title: 'Intro', startTime: 0, endTime: 15 },
    { index: 1, title: 'Part one', startTime: 15, endTime: 30 },
    { index: 2, title: 'Part two', startTime: 30, endTime: 45 },
    { index: 3, title: 'Credits', startTime: 45, endTime: 60 },
];
const CHAPTERS_VTT = 'WEBVTT\n\n00:00.000 --> 00:15.000\nIntro\n\n00:15.000 --> 00:30.000\nPart one\n\n' +
    '00:30.000 --> 00:45.000\nPart two\n\n00:45.000 --> 01:00.000\nCredits\n';

const WRAPPER = '#fluid_video_wrapper_fluid-player-e2e-case';
const BAR = '.fluid_controls_progress_container';

type Opened = { errors: Error[]; chapterRequests: Request[]; vttRequests: Request[]; consoleLines: string[] };

async function openCase(page: Page, caseName: string, waitForChapters = true): Promise<Opened> {
    const opened: Opened = { errors: [], chapterRequests: [], vttRequests: [], consoleLines: [] };
    page.on('pageerror', error => opened.errors.push(error));
    page.on('console', (message: ConsoleMessage) => opened.consoleLines.push(message.text()));
    page.on('request', (request) => {
        const url = request.url();
        if (/\.vtt(\?|$)/.test(url)) {
            opened.vttRequests.push(request);
        }
        if (/chapters[^/]*\.vtt(\?|$)/.test(url)) {
            opened.chapterRequests.push(request);
        }
    });

    await page.goto(`/chapters_e2e.html?case=${caseName}`);
    await waitForDuration(page);

    if (waitForChapters) {
        await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].instance.getChapters().length > 0);
    }

    return opened;
}

async function waitForDuration(page: Page) {
    await page.waitForFunction(() => {
        const video = document.querySelector('video') as HTMLVideoElement;
        return video && video.readyState >= 1 && video.duration > 0;
    });
}

const getChapters = (page: Page) => page.evaluate(() => (window as any).fluidPlayerDebug[0].instance.getChapters());
const getCurrentChapter = (page: Page) =>
    page.evaluate(() => (window as any).fluidPlayerDebug[0].instance.getCurrentChapter());
const chapterEvents = (page: Page) => page.evaluate(() => (window as any).chapterEvents);
const eventTitles = async (page: Page) =>
    (await chapterEvents(page)).map((event: any) => event.chapter ? event.chapter.title : null);
const isPlayingAd = (page: Page) =>
    page.evaluate(() => (window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd);

async function barBox(page: Page) {
    return (await page.locator(BAR).boundingBox())!;
}

// Centres of the gap elements, as times of the 60 s video
async function gapTimes(page: Page): Promise<number[]> {
    const box = await barBox(page);
    const gaps = page.locator(`${BAR} .fluid_chapters .fluid_chapter_gap`);
    const times: number[] = [];
    for (let i = 0; i < await gaps.count(); i++) {
        const gap = (await gaps.nth(i).boundingBox())!;
        times.push((gap.x + gap.width / 2 - box.x) / box.width * DURATION);
    }
    return times;
}

// Every gap centre within 1 px of the expected time
async function expectGapsAt(page: Page, expectedTimes: number[]) {
    const box = await barBox(page);
    const gaps = page.locator(`${BAR} .fluid_chapters .fluid_chapter_gap`);
    await expect(gaps).toHaveCount(expectedTimes.length);
    for (let i = 0; i < expectedTimes.length; i++) {
        const gap = (await gaps.nth(i).boundingBox())!;
        expect(Math.abs(gap.x + gap.width / 2 - (box.x + box.width * expectedTimes[i] / DURATION)))
            .toBeLessThanOrEqual(1);
    }
}

// Hover the progress bar at a time of the 60 s video. The initial play overlay intercepts hovers: move by coordinates
async function hoverAt(page: Page, second: number) {
    const videoBox = (await page.locator('#fluid-player-e2e-case').boundingBox())!;
    await page.mouse.move(videoBox.x + videoBox.width / 2, videoBox.y + videoBox.height / 2);
    const box = await barBox(page);
    await page.mouse.move(box.x + box.width * second / DURATION, box.y + box.height / 2);
    return box;
}

async function clickBarAt(page: Page, second: number) {
    const box = await barBox(page);
    await page.mouse.click(box.x + box.width * second / DURATION, box.y + box.height / 2);
}

async function startPlayback(page: Page) {
    await page.locator(WRAPPER).click();
    await waitForVideoToPlay(page.locator('video'));
}

async function seekPaused(page: Page, second: number) {
    await setVideoCurrentTime(page.locator('video'), second);
    await page.waitForFunction((t) => {
        const video = document.querySelector('video') as HTMLVideoElement;
        return !video.seeking && Math.abs(video.currentTime - t) < 0.01;
    }, second);
}

async function setPlaybackRate(page: Page, rate: number) {
    await page.evaluate((r) => { (document.querySelector('video') as HTMLVideoElement).playbackRate = r; }, rate);
}

const title = (page: Page) => page.locator(`${BAR} .fluid_chapter_title`);

const MIN_GAP_SPACING_PX = 6;

// The drawn gaps as percentages of the bar, from the gap elements and from the mask's transparent stops
async function drawnGaps(page: Page) {
    return page.evaluate((bar) => {
        const container = document.querySelector(bar) as HTMLElement;
        const lefts = Array.from(container.querySelectorAll('.fluid_chapters .fluid_chapter_gap'))
            .map(gap => parseFloat((gap as HTMLElement).style.left));
        const mask = container.style.getPropertyValue('--fluid-chapters-mask');
        const masked = Array.from(mask.matchAll(/transparent calc\(([\d.]+)% - 1px\)/g)).map(match => parseFloat(match[1]));
        return { lefts, masked, width: container.getBoundingClientRect().width };
    }, BAR);
}

// Drawn gaps at least 6 px apart, the same in the elements and the mask; returns their percentages
async function expectThinnedGaps(page: Page) {
    const { lefts, masked, width } = await drawnGaps(page);
    expect(lefts.length).toBeGreaterThan(0);
    expect(masked).toEqual(lefts);
    for (let i = 1; i < lefts.length; i++) {
        // The percentages are rounded to 4 decimals: allow that much
        expect((lefts[i] - lefts[i - 1]) / 100 * width).toBeGreaterThanOrEqual(MIN_GAP_SPACING_PX - 0.01);
    }
    return lefts;
}

// 50000 chapters of 2 ms: the first 500 (0 to 1 s) are drawn, with a debug message, and the page still answers
async function expectCapped(page: Page, opened: Opened) {
    const chapters = await getChapters(page);
    expect(chapters).toHaveLength(500);
    expect(chapters[0]).toEqual({ index: 0, title: 'Chapter 0', startTime: 0, endTime: 0.002 });
    expect(chapters[499].title).toBe('Chapter 499');
    expect(chapters[499].endTime).toBeCloseTo(1, 6);
    // 500 gap times (each start but the first, and the end of the last) in about 15 px: only a few are drawn
    await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
    const lefts = await expectThinnedGaps(page);
    expect(lefts.length).toBeLessThan(10);
    expect(opened.consoleLines.some(line => line.includes('only the first 500 are drawn'))).toBe(true);
    expect(opened.errors).toEqual([]);

    // Mid-chapter 250 (0.500 to 0.502); the seek lands within 10 ms, so check against the reached time
    await seekPaused(page, 0.501);
    const time = await page.evaluate(() => (document.querySelector('video') as HTMLVideoElement).currentTime);
    const current = await getCurrentChapter(page);
    expect(current.startTime).toBeLessThanOrEqual(time);
    expect(current.endTime).toBeGreaterThan(time);
    expect(current.title).toBe(`Chapter ${current.index}`);
    expect(current.index).toBeGreaterThanOrEqual(245);
    expect(current.index).toBeLessThanOrEqual(255);
    await seekPaused(page, 30);
    expect(await getCurrentChapter(page)).toBeNull();
}

test.describe('chapters on the progress bar', () => {

    test.beforeEach(async ({ page }) => {
        console.log(`Running ${test.info().title}`);
        await page.setViewportSize({ width: 1280, height: 800 });
    });

    test('the option merges without errors, and keeps the other layout options', async ({ page }) => {
        const file = await openCase(page, 'file');
        expect(file.errors).toEqual([]);
        expect(await page.evaluate(() => (window as any).fluidPlayerDebug[0].internals.displayOptions.layoutControls.chapters))
            .toEqual({ file: '/static/e2e/chapters.vtt' });

        const color = await openCase(page, 'color');
        expect(color.errors).toEqual([]);
        const layout = await page.evaluate(() => {
            const controls = (window as any).fluidPlayerDebug[0].internals.displayOptions.layoutControls;
            return { chapters: controls.chapters, primaryColor: controls.primaryColor };
        });
        expect(layout).toEqual({ chapters: { file: '/static/e2e/chapters.vtt' }, primaryColor: '#e91e63' });

        const list = await openCase(page, 'list');
        expect(list.errors).toEqual([]);
        const listState = await page.evaluate(() => ({
            option: (window as any).fluidPlayerDebug[0].internals.displayOptions.layoutControls.chapters,
            pageList: (window as any).cases.list.chapters.list,
        }));
        // The publisher's list is used as given and never changed by the player
        expect(listState.option.list).toEqual(listState.pageList);
        expect(listState.pageList).toEqual(FIXTURE_CHAPTERS.map(({ index, ...rest }) => rest));

        await openCase(page, 'none', false);
        expect(await page.evaluate(() => (window as any).fluidPlayerDebug[0].internals.displayOptions.layoutControls.chapters))
            .toBeNull();
    });

    test('draws a gap at each chapter start from a WebVTT file, requested once without credentials', async ({ page }) => {
        const { chapterRequests, errors } = await openCase(page, 'file');

        await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
        await expectGapsAt(page, [15, 30, 45]);

        // None at 0 or at the end
        for (const time of await gapTimes(page)) {
            expect(time).toBeGreaterThan(1);
            expect(time).toBeLessThan(DURATION - 1);
        }

        expect(chapterRequests).toHaveLength(1);
        expect(chapterRequests[0].url()).toMatch(/\/static\/e2e\/chapters\.vtt$/);
        expect((await chapterRequests[0].allHeaders())['cookie']).toBeUndefined();
        expect(errors).toEqual([]);
    });

    test('the gaps follow resizes', async ({ page }) => {
        const { chapterRequests } = await openCase(page, 'file');
        await expectGapsAt(page, [15, 30, 45]);

        await page.setViewportSize({ width: 400, height: 700 });
        await expectGapsAt(page, [15, 30, 45]);

        await page.setViewportSize({ width: 1280, height: 800 });
        await expectGapsAt(page, [15, 30, 45]);

        // Resizing doesn't request the file again
        expect(chapterRequests).toHaveLength(1);
    });

    test.describe('dense chapters: gaps under 6 px from the previous drawn one are skipped', () => {
        // 500 chapters 0.1 s apart (0 to 50 s), no end times: 499 gap times, about 1.5 px apart at 1280 px
        test('at 1280 px, fewer gaps 6 px apart or more, in the elements and the mask; every chapter is kept', async ({ page }) => {
            await openCase(page, 'dense-list');

            const chapters = await getChapters(page);
            expect(chapters).toHaveLength(500);
            expect(chapters[123]).toEqual({ index: 123, title: 'Chapter 123', startTime: 12.3, endTime: 12.4 });

            const lefts = await expectThinnedGaps(page);
            expect(lefts.length).toBeLessThan(499);
            expect(lefts.length).toBeGreaterThan(50);
            // The first gap is always drawn
            expect(lefts[0]).toBeCloseTo(0.1 / DURATION * 100, 3);
        });

        test('hovering a chapter whose gap was skipped shows its title', async ({ page }) => {
            // The player fills the page width: tall enough for its progress bar to be on screen. 1000 px wide, so the
            // gaps are 4 chapters apart and some chapter has no drawn gap on either side
            await page.setViewportSize({ width: 1000, height: 1000 });
            await openCase(page, 'dense-list');
            const lefts = await expectThinnedGaps(page);
            const drawnStarts = new Set(lefts.map(left => Math.round(left / 100 * DURATION * 10)));

            // A chapter whose start and both neighbours' starts were skipped, so a hover a pixel off still lands on a
            // chapter without a gap
            let index = 200;
            while ([index - 1, index, index + 1].some(i => drawnStarts.has(i))) {
                index++;
            }
            expect(index).toBeLessThan(499);

            await hoverAt(page, index / 10 + 0.05);
            await expect(title(page)).toBeVisible();
            const shown = await title(page).textContent();
            expect([`Chapter ${index - 1}`, `Chapter ${index}`, `Chapter ${index + 1}`]).toContain(shown);
            expect(drawnStarts.has(Number(shown!.replace('Chapter ', '')))).toBe(false);
        });

        test('narrowing the bar thins the gaps further, widening brings them back', async ({ page }) => {
            const opened = await openCase(page, 'dense-list');
            const wide = await expectThinnedGaps(page);

            await page.setViewportSize({ width: 400, height: 700 });
            await expect.poll(async () => (await drawnGaps(page)).lefts.length).toBeLessThan(wide.length);
            const narrow = await expectThinnedGaps(page);
            expect(narrow.length).toBeGreaterThan(5);

            await page.setViewportSize({ width: 1280, height: 800 });
            await expect.poll(async () => (await drawnGaps(page)).lefts).toEqual(wide);
            await expectThinnedGaps(page);

            expect(await getChapters(page)).toHaveLength(500);
            expect(opened.errors).toEqual([]);
            // The thinning is logged once, not on every redraw while the window is resized
            expect(opened.consoleLines.filter(line => line.includes('chapter gaps drawn'))).toHaveLength(1);
        });

        test('without ResizeObserver, the gaps follow theater mode and the mini player', async ({ page }) => {
            // Browsers without ResizeObserver: theater mode and the mini player resize the bar without a window event
            await page.addInitScript(() => { delete (window as any).ResizeObserver; });
            const opened = await openCase(page, 'dense-list');
            expect(await page.evaluate(() => typeof (window as any).ResizeObserver)).toBe('undefined');
            const toggleTheater = () => page.evaluate(() => (window as any).fluidPlayerDebug[0].internals.theatreToggle());
            const barWidth = async () => (await drawnGaps(page)).width;

            // Theater mode widens this page's bar by a few px only (the body margins). Size the page so that it
            // crosses 900 px, where 0.4 s (4 chapters) becomes 6 px or more and more gaps fit.
            // Keep the vertical scrollbar's space constant, so that it can't appear at one size and not at another
            // on platforms where it takes space, and set the final height before measuring
            await page.addStyleTag({ content: 'html { overflow-y: scroll; }' });
            await page.setViewportSize({ width: page.viewportSize()!.width, height: 800 });
            const measure = async () => {
                const normalWidth = await barWidth();
                await toggleTheater();
                const theaterWidth = await barWidth();
                await toggleTheater();
                await expect.poll(barWidth).toBe(normalWidth);
                return { normalWidth, theaterWidth };
            };
            let sizes = await measure();
            // Resize until the bar sits below 900 px and theater mode takes it above; re-measured after every resize
            for (let attempt = 0; attempt < 3; attempt++) {
                if (sizes.normalWidth < 900 && sizes.theaterWidth > 900) {
                    break;
                }
                expect(sizes.theaterWidth - sizes.normalWidth).toBeGreaterThan(4);
                const target = 900 - (sizes.theaterWidth - sizes.normalWidth) / 2;
                const viewportWidth = page.viewportSize()!.width + Math.round(target - sizes.normalWidth);
                await page.setViewportSize({ width: viewportWidth, height: 800 });
                await expect.poll(barWidth).not.toBe(sizes.normalWidth);
                sizes = await measure();
            }
            const normalWidth = sizes.normalWidth;
            expect(normalWidth).toBeLessThan(900);
            expect(sizes.theaterWidth).toBeGreaterThan(900);
            await expect.poll(async () => (await drawnGaps(page)).lefts.length).toBeLessThan(125);
            const normal = await expectThinnedGaps(page);

            // Theater mode widens the bar: more gaps fit
            await toggleTheater();
            expect(await barWidth()).toBeGreaterThan(900);
            await expect.poll(async () => (await drawnGaps(page)).lefts.length).toBeGreaterThan(normal.length);
            await expectThinnedGaps(page);

            await toggleTheater();
            await expect.poll(async () => (await drawnGaps(page)).lefts).toEqual(normal);

            // The mini player narrows it: fewer gaps, still 6 px apart
            await page.evaluate(() => (window as any).instance.toggleMiniPlayer(true));
            expect((await drawnGaps(page)).width).toBeLessThan(normalWidth);
            await expect.poll(async () => (await drawnGaps(page)).lefts.length).toBeLessThan(normal.length);
            await expectThinnedGaps(page);

            await page.evaluate(() => (window as any).instance.toggleMiniPlayer(false));
            await expect.poll(async () => (await drawnGaps(page)).lefts).toEqual(normal);

            expect(opened.errors).toEqual([]);
        });
    });

    test('the track, played and buffered bars are masked, the knob is not', async ({ page }) => {
        await openCase(page, 'color');

        const styles = await page.evaluate(() => {
            const maskOf = (style: CSSStyleDeclaration) =>
                (style.maskImage && style.maskImage !== 'none') ? style.maskImage : ((style as any).webkitMaskImage || 'none');
            const bar = document.querySelector('.fluid_controls_progress_container') as HTMLElement;
            const track = bar.querySelector('.fluid_controls_progress')!;
            const played = bar.querySelector('.fluid_controls_currentprogress')!;
            const knob = bar.querySelector('.fluid_controls_currentpos')!;
            const buffered = bar.querySelector('.fluid_controls_buffered')!;
            return {
                trackMask: maskOf(getComputedStyle(track, '::before')),
                playedMask: maskOf(getComputedStyle(played, '::before')),
                playedBeforeColor: getComputedStyle(played, '::before').backgroundColor,
                bufferedMask: maskOf(getComputedStyle(buffered)),
                playedElementMask: maskOf(getComputedStyle(played)),
                knobMask: maskOf(getComputedStyle(knob)),
                gapColours: Array.from(bar.querySelectorAll('.fluid_chapter_gap'))
                    .map(gap => getComputedStyle(gap).backgroundColor),
            };
        });

        // 3 transparent gaps; engines may serialise each two-position stop as two stops
        const transparentStops = /transparent|rgba\(0, 0, 0, 0\)/g;
        for (const mask of [styles.trackMask, styles.playedMask, styles.bufferedMask]) {
            expect(mask).toContain('linear-gradient');
            expect([3, 6]).toContain(mask.match(transparentStops)!.length);
        }

        // The knob is a child of the played bar: neither of them carries a mask, only the ::before does
        expect(styles.playedElementMask).toBe('none');
        expect(styles.knobMask).toBe('none');

        // primaryColor '#e91e63' is kept on the played bar
        expect(styles.playedBeforeColor).toBe('rgb(233, 30, 99)');

        // Never the ad marker yellow
        expect(styles.gapColours).toHaveLength(3);
        for (const colour of styles.gapColours) {
            expect(colour).not.toBe('rgb(255, 204, 0)');
        }
    });

    test('clicking the bar seeks as before, also exactly on a gap', async ({ page }) => {
        await openCase(page, 'file');
        const video = page.locator('video');

        await clickBarAt(page, DURATION / 2);
        await expect.poll(() => getVideoCurrentTime(video)).toBeGreaterThan(29);
        expect(Math.abs(await getVideoCurrentTime(video) - 30)).toBeLessThanOrEqual(0.5);

        const firstGap = (await page.locator('.fluid_chapter_gap').first().boundingBox())!;
        const box = await barBox(page);
        await page.mouse.click(firstGap.x + firstGap.width / 2, box.y + box.height / 2);
        await expect.poll(async () => Math.abs(await getVideoCurrentTime(video) - 15)).toBeLessThanOrEqual(0.5);
    });

    test('gaps are transparent fluid_ elements a publisher can restyle, with no new colour option', async ({ page }) => {
        await openCase(page, 'file');

        const holder = page.locator(`${BAR} > .fluid_chapters`);
        await expect(holder).toHaveCount(1);
        await expect(holder.locator('.fluid_chapter_gap')).toHaveCount(3);

        const info = await page.evaluate(() => {
            const bar = document.querySelector('.fluid_controls_progress_container') as HTMLElement;
            const gaps = Array.from(bar.querySelectorAll('.fluid_chapter_gap')) as HTMLElement[];
            const classes = new Set<string>(Array.from(bar.classList));
            bar.querySelectorAll('*').forEach(element => element.classList.forEach(name => classes.add(name)));
            const layout = (window as any).fluidPlayerDebug[0].internals.displayOptions.layoutControls;
            return {
                pointerEvents: gaps.map(gap => getComputedStyle(gap).pointerEvents),
                colours: gaps.map(gap => getComputedStyle(gap).backgroundColor),
                tabIndexes: gaps.map(gap => gap.tabIndex),
                holderPointerEvents: getComputedStyle(bar.querySelector('.fluid_chapters')!).pointerEvents,
                classes: Array.from(classes),
                colourOptions: Object.keys(layout).filter(key => /colou?r/i.test(key)).sort(),
            };
        });

        expect(info.pointerEvents).toEqual(['none', 'none', 'none']);
        expect(info.holderPointerEvents).toBe('none');
        expect(info.colours).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
        expect(info.tabIndexes).toEqual([-1, -1, -1]);
        for (const name of info.classes) {
            expect(name).toMatch(/^fluid_/);
        }
        expect(info.colourOptions).toEqual(['adProgressColor', 'primaryColor']);

        // A plain publisher rule colours the gaps
        await page.addStyleTag({ content: '.fluid_chapter_gap { background: red; }' });
        await expect(page.locator('.fluid_chapter_gap').first()).toHaveCSS('background-color', 'rgb(255, 0, 0)');
    });

    test('publisher backgrounds on the track and played bars are kept, with the gaps cut into them', async ({ page }) => {
        await page.route('**/chapters_e2e.html*', async (route) => {
            const response = await route.fetch();
            const body = (await response.text()).replace('</head>', `<style>
                .fluid_controls_progress { background: rgb(0, 255, 102) !important; border-radius: 5px; }
                .fluid_controls_currentprogress { background: linear-gradient(90deg, rgb(255, 255, 0), rgb(255, 0, 255)) !important; }
            </style></head>`);
            await route.fulfill({ response, body });
        });
        await openCase(page, 'file');
        await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);

        const styles = await page.evaluate(() => ['.fluid_controls_progress', '.fluid_controls_currentprogress'].map((selector) => {
            const element = document.querySelector(selector)!;
            const own = getComputedStyle(element);
            const painted = getComputedStyle(element, '::before');
            return {
                ownClip: own.backgroundClip || own.webkitBackgroundClip,
                colour: painted.backgroundColor,
                image: painted.backgroundImage,
                radius: painted.borderTopLeftRadius,
                mask: painted.maskImage || painted.webkitMaskImage,
            };
        }));

        // Nothing painted by the bars themselves, which would fill the gaps
        expect(styles.map(style => style.ownClip)).toEqual(['text', 'text']);
        expect(styles[0].colour).toBe('rgb(0, 255, 102)');
        expect(styles[0].radius).toBe('5px');
        expect(styles[1].image).toContain('rgb(255, 0, 255)');
        styles.forEach(style => expect(style.mask).toContain('linear-gradient'));
    });

    test('a publisher ::before on the bars does not resize the painted bars', async ({ page }) => {
        await openCase(page, 'file');
        await setVideoCurrentTime(page.locator('video'), 40);
        // The played bar follows on a timeupdate
        await expect.poll(async () => (await page.locator('.fluid_controls_currentprogress').boundingBox())?.width).toBeGreaterThan(100);
        await page.addStyleTag({ content: `
            .fluid_controls_progress::before, .fluid_controls_currentprogress::before {
                content: ''; position: absolute; top: -4px; width: 4px; height: 12px; margin: 2px; opacity: 0.1; background: red;
            }
        ` });

        const sizes = await page.evaluate(() => ['.fluid_controls_progress', '.fluid_controls_currentprogress'].map((selector) => {
            const element = document.querySelector(selector) as HTMLElement;
            const { width, height, opacity } = getComputedStyle(element, '::before');
            return { painted: [parseFloat(width), parseFloat(height)], bar: [element.clientWidth, element.clientHeight], opacity };
        }));
        for (const { painted, bar, opacity } of sizes) {
            expect(bar[0]).toBeGreaterThan(100);
            expect(Math.abs(painted[0] - bar[0])).toBeLessThanOrEqual(1);
            expect(Math.abs(painted[1] - bar[1])).toBeLessThanOrEqual(1);
            expect(opacity).toBe('1');
        }
    });

    test('a publisher hover colour on the played bar works, and the gaps stay see-through', async ({ page }) => {
        await openCase(page, 'file');
        await setVideoCurrentTime(page.locator('video'), 40);
        // The played bar follows on a timeupdate
        await expect.poll(async () => (await page.locator('.fluid_controls_currentprogress').boundingBox())?.width).toBeGreaterThan(100);
        await page.addStyleTag({ content: `
            .fluid_controls_currentprogress { background-color: rgb(255, 0, 0) !important; }
            .fluid_controls_progress_container:hover .fluid_controls_currentprogress { background-color: rgb(0, 255, 0) !important; }
        ` });

        // Colours on screen in the middle of the bar's height: inside "Intro", and in the gap at 15 s
        const pixels = async () => {
            const box = await barBox(page);
            const track = (await page.locator('.fluid_controls_progress').boundingBox())!;
            const clip = { x: Math.floor(box.x), y: Math.floor(track.y + track.height / 2), width: Math.ceil(box.width), height: 1 };
            const image = (await page.screenshot({ clip })).toString('base64');
            return page.evaluate(async ([data, width, bar, gap]) => {
                const picture = new Image();
                picture.src = `data:image/png;base64,${data}`;
                await picture.decode();
                const canvas = document.createElement('canvas');
                canvas.width = picture.width;
                canvas.height = 1;
                const context = canvas.getContext('2d')!;
                context.drawImage(picture, 0, 0);
                const scale = picture.width / width; // screenshots are in device pixels
                const at = (x: number) => Array.from(context.getImageData(Math.floor(x * scale), 0, 1, 1).data.slice(0, 3));
                return { bar: at(bar), gap: at(gap) };
            }, [image, clip.width, box.x - clip.x + box.width * 7 / DURATION, box.x - clip.x + box.width * 15 / DURATION] as const);
        };

        await page.mouse.move(0, 0);
        const idle = await pixels();
        expect(idle.bar).toEqual([255, 0, 0]);
        expect(idle.gap[0]).toBeLessThan(200);

        await hoverAt(page, 50);
        const hovered = await pixels();
        expect(hovered.bar).toEqual([0, 255, 0]);
        expect(hovered.gap[1]).toBeLessThan(200);
    });

    for (const caseName of ['file', 'preroll']) {
        test(`a plain publisher rule sets the gap width, also without a colour (${caseName})`, async ({ page }) => {
            // Before the player's own styles, so the rule can't win by coming last
            await page.route('**/chapters_e2e.html*', async (route) => {
                const response = await route.fetch();
                const body = (await response.text()).replace('<head>', '<head><style>.fluid_chapter_gap { width: 12px; }</style>');
                await route.fulfill({ response, body });
            });
            await openCase(page, caseName);
            if (caseName === 'preroll') {
                await page.evaluate(() => (window as any).fluidPlayerDebug[0].instance.play());
                await expect.poll(() => isPlayingAd(page)).toBe(true);
                await expect.poll(() => isPlayingAd(page), { timeout: 15000 }).toBe(false);
            }

            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            await expect(page.locator('.fluid_chapter_gap').first()).toHaveCSS('width', '12px');
            await expectGapsAt(page, [15, 30, 45]);
            const mask = await page.locator(BAR).evaluate(bar => (bar as HTMLElement).style.getPropertyValue('--fluid-chapters-mask'));
            expect(mask.match(/transparent calc\([\d.]+% - 6px\) calc\([\d.]+% \+ 6px\)/g)).toHaveLength(3);
        });
    }

    test('a list draws the same gaps and requests no file', async ({ page }) => {
        const { vttRequests } = await openCase(page, 'list');

        await expectGapsAt(page, [15, 30, 45]);
        expect(await getChapters(page)).toEqual(FIXTURE_CHAPTERS);
        expect(vttRequests).toHaveLength(0);
    });

    test('a list entry without endTime runs to the next start or to the end', async ({ page }) => {
        await openCase(page, 'no-end');

        await expectGapsAt(page, [15, 30, 38, 45]);
        expect(await getChapters(page)).toEqual([
            { index: 0, title: 'Intro', startTime: 0, endTime: 15 },
            { index: 1, title: 'Part one', startTime: 15, endTime: 30 },
            { index: 2, title: 'Part two', startTime: 30, endTime: 38 },
            { index: 3, title: 'Credits', startTime: 45, endTime: 60 },
        ]);
    });

    test('the file wins when both file and list are set, with a debug message', async ({ page }) => {
        const { chapterRequests, consoleLines } = await openCase(page, 'both');

        expect((await getChapters(page)).map((chapter: any) => chapter.title))
            .toEqual(['Intro', 'Part one', 'Part two', 'Credits']);
        expect(chapterRequests).toHaveLength(1);
        expect(consoleLines.some(line => line.includes('chapters.file is used'))).toBe(true);
    });

    test('hovering shows the chapter title above the hover time', async ({ page }) => {
        await openCase(page, 'file');
        const video = page.locator('video');
        await expect(title(page)).toBeHidden();

        await hoverAt(page, 22.5);
        await expect(title(page)).toBeVisible();
        await expect(title(page)).toHaveText('Part one');
        await expect(page.locator('.fluid_timeline_preview')).toHaveText(/^0?0:22$/);

        const titleBox = (await title(page).boundingBox())!;
        const timeBox = (await page.locator('.fluid_timeline_preview').boundingBox())!;
        expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(timeBox.y + 0.5);
        // Same left edge as the hover time, so they read as one tooltip
        expect(Math.abs(titleBox.x - timeBox.x)).toBeLessThanOrEqual(1);

        // Hovering doesn't play or seek
        expect(await getVideoCurrentTime(video)).toBe(0);
        expect(await video.evaluate(v => (v as HTMLVideoElement).paused)).toBe(true);

        // Leaving the bar hides it
        await page.mouse.move(0, 0);
        await expect(title(page)).toBeHidden();
    });

    test('after a click on the bar the hover time stays with the title, and both hide when the pointer leaves', async ({ page }) => {
        await openCase(page, 'file');
        const timeTooltip = page.locator('.fluid_timeline_preview');

        const box = await hoverAt(page, 22.5);
        await expect(timeTooltip).toBeVisible();
        // The seek moves the played bar and its handle under the still pointer
        await clickBarAt(page, 22.5);
        await expect.poll(() => getVideoCurrentTime(page.locator('video'))).toBeGreaterThan(22);
        await page.waitForTimeout(500);
        await expect(title(page)).toBeVisible();
        await expect(timeTooltip).toBeVisible();

        // Up, off the bar and onto where the hover time was
        const timeBox = (await timeTooltip.boundingBox())!;
        await page.mouse.move(box.x + box.width * 22.5 / DURATION + 5, timeBox.y + 5);
        await expect(timeTooltip).toBeHidden();
        await expect(title(page)).toBeHidden();
    });

    test('without chapters, a click on the bar hides the hover time, as before', async ({ page }) => {
        await openCase(page, 'none', false);
        const timeTooltip = page.locator('.fluid_timeline_preview');

        await hoverAt(page, 22.5);
        await expect(timeTooltip).toBeVisible();
        await clickBarAt(page, 22.5);
        await expect(timeTooltip).toBeHidden();
    });

    test('an Infinity end is cut at the end of the video', async ({ page }) => {
        await openCase(page, 'endless');

        expect(await getChapters(page)).toEqual([
            { index: 0, title: 'Intro', startTime: 0, endTime: 15 },
            { index: 1, title: 'Part one', startTime: 15, endTime: 60 },
        ]);
    });

    test('a video already playing when the player is created reports its chapters', async ({ page }) => {
        await openCase(page, 'none', false);
        await page.evaluate(async () => {
            const w = window as any;
            const video = document.createElement('video');
            video.id = 'already-playing';
            video.muted = true;
            video.innerHTML = '<source src="/static/media/content_60s.mp4" type="video/mp4">';
            document.body.appendChild(video);
            await video.play();
            await new Promise<void>((resolve) => {
                const check = () => video.currentTime > 0.3 ? resolve() : setTimeout(check, 20);
                check();
            });

            w.titles = [];
            w.fluidPlayer('already-playing', { layoutControls: { chapters: { list: [
                { startTime: 0, endTime: 3, title: 'Intro' },
                { startTime: 3, title: 'Part one' },
            ] } } }).on('chapterChange', (event: CustomEvent) => w.titles.push(event.detail.chapter.title));
        });

        await expect.poll(() => page.evaluate(() => (window as any).titles)).toEqual(['Intro', 'Part one']);
    });

    test('the title shares the hover time left edge, and stays inside the bar at both ends', async ({ page }) => {
        await openCase(page, 'file');
        const timeTooltip = page.locator('.fluid_timeline_preview');

        // Left edge, middle and towards the right edge: the same anchor as the hover time
        for (const second of [0.3, 1, 30, 56]) {
            const box = await hoverAt(page, second);
            await expect(title(page)).toBeVisible();
            const titleBox = (await title(page).boundingBox())!;
            const timeBox = (await timeTooltip.boundingBox())!;
            expect(Math.abs(titleBox.x - timeBox.x), `${second}s`).toBeLessThanOrEqual(1);
            expect(titleBox.x, `${second}s`).toBeGreaterThanOrEqual(box.x - 0.5);
            expect(titleBox.x + titleBox.width, `${second}s`).toBeLessThanOrEqual(box.x + box.width + 0.5);
        }

        // At both very ends, on a narrower (920 px) player too: same left edge, and neither runs past the bar.
        // A fresh page per width: shrinking the window under the pointer fades the control bar out
        for (const width of [1280, 1022]) {
            await page.setViewportSize({ width, height: 800 });
            await openCase(page, 'file');
            for (const second of [0.1, 59.7]) {
                const box = await hoverAt(page, second);
                await expect(title(page)).toBeVisible();
                const titleBox = (await title(page).boundingBox())!;
                const timeBox = (await timeTooltip.boundingBox())!;
                const where = `${width}px, ${second}s`;
                expect(Math.abs(titleBox.x - timeBox.x), where).toBeLessThanOrEqual(1);
                for (const element of [titleBox, timeBox]) {
                    expect(element.x, where).toBeGreaterThanOrEqual(box.x - 0.5);
                    expect(element.x + element.width, where).toBeLessThanOrEqual(box.x + box.width + 0.5);
                }
            }
        }

        // A title wider than the hover time: both move left together at the right end
        await page.setViewportSize({ width: 1280, height: 800 });
        await openCase(page, 'long-title');
        const box = await hoverAt(page, 59.7);
        const titleBox = (await title(page).boundingBox())!;
        const timeBox = (await timeTooltip.boundingBox())!;
        expect(titleBox.width).toBeGreaterThan(timeBox.width);
        expect(Math.abs(titleBox.x - timeBox.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(titleBox.x + titleBox.width - (box.x + box.width))).toBeLessThanOrEqual(1);
    });

    test('without chapters, the hover time stays inside the bar at both ends', async ({ page }) => {
        const timeTooltip = page.locator('.fluid_timeline_preview');

        for (const width of [1280, 1022]) {
            await page.setViewportSize({ width, height: 800 });
            await openCase(page, 'none', false);
            for (const second of [0.1, 30, 59.7]) {
                const box = await hoverAt(page, second);
                await expect(timeTooltip).toBeVisible();
                const timeBox = (await timeTooltip.boundingBox())!;
                const where = `${width}px, ${second}s`;
                expect(timeBox.x, where).toBeGreaterThanOrEqual(box.x - 0.5);
                expect(timeBox.x + timeBox.width, where).toBeLessThanOrEqual(box.x + box.width + 0.5);
                if (second === 30) {
                    // Away from the ends it still starts at the pointer, as before
                    expect(Math.abs(timeBox.x - (box.x + box.width * second / DURATION)), where).toBeLessThanOrEqual(1);
                }
            }
        }
    });

    test('with thumbnails, the title sits over the thumbnail bottom edge', async ({ page }) => {
        await openCase(page, 'thumbs');
        await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.timelinePreviewData.length > 0);

        const box = await hoverAt(page, 37.5);
        const thumbnail = page.locator('.fluid_timeline_preview_container');
        await expect(thumbnail).toBeVisible();
        await expect(title(page)).toBeVisible();
        // Title only, no time added
        await expect(title(page)).toHaveText('Part two');

        const thumbBox = (await thumbnail.boundingBox())!;
        const titleBox = (await title(page).boundingBox())!;
        expect(titleBox.x).toBeGreaterThanOrEqual(thumbBox.x - 0.5);
        expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(thumbBox.x + thumbBox.width + 0.5);
        expect(Math.abs((titleBox.y + titleBox.height) - (thumbBox.y + thumbBox.height))).toBeLessThanOrEqual(1.5);

        // The thumbnail itself is where it is without chapters: centred on the pointer, 14px above the bar
        expect(Math.abs(thumbBox.x + thumbBox.width / 2 - (box.x + box.width * 37.5 / DURATION))).toBeLessThanOrEqual(2);
        await expect(thumbnail).toHaveCSS('bottom', '14px');
    });

    test('with thumbnails, the thumbnail and its title stay inside the bar at both ends', async ({ page }) => {
        await openCase(page, 'thumbs');
        await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.timelinePreviewData.length > 0);
        const thumbnail = page.locator('.fluid_timeline_preview_container');

        for (const [second, chapterTitle] of [[0.2, 'Intro'], [22.5, 'Part one'], [59.8, 'Credits']] as [number, string][]) {
            const box = await hoverAt(page, second);
            await expect(thumbnail).toBeVisible();
            await expect(title(page)).toHaveText(chapterTitle);
            const thumbBox = (await thumbnail.boundingBox())!;
            const titleBox = (await title(page).boundingBox())!;
            const wrapperBox = (await page.locator(WRAPPER).boundingBox())!;
            const where = `${second}s`;
            for (const [name, b] of [['thumbnail', thumbBox], ['title', titleBox]] as const) {
                expect(b.x, `${name} ${where}`).toBeGreaterThanOrEqual(box.x - 0.5);
                expect(b.x + b.width, `${name} ${where}`).toBeLessThanOrEqual(box.x + box.width + 0.5);
                expect(b.x, `${name} ${where}`).toBeGreaterThanOrEqual(wrapperBox.x);
                expect(b.x + b.width, `${name} ${where}`).toBeLessThanOrEqual(wrapperBox.x + wrapperBox.width);
            }
            // The title stays over the thumbnail
            expect(titleBox.x, where).toBeGreaterThanOrEqual(thumbBox.x - 0.5);
            expect(titleBox.x + titleBox.width, where).toBeLessThanOrEqual(thumbBox.x + thumbBox.width + 0.5);
            if (second === 22.5) {
                // Away from the ends the thumbnail is still centred on the pointer
                expect(Math.abs(thumbBox.x + thumbBox.width / 2 - (box.x + box.width * second / DURATION)), where)
                    .toBeLessThanOrEqual(2);
            }
        }
    });

    test.describe('touch', () => {
        test.use({ hasTouch: true });

        // Touch events at a time of the 60 s video. Built in the page: Playwright only has tap()
        const touchAt = (page: Page, type: string, second: number) => page.evaluate(([eventType, s, duration]) => {
            const bar = document.querySelector('.fluid_controls_progress_container') as HTMLElement;
            const rect = bar.getBoundingClientRect();
            const point = { clientX: rect.left + rect.width * s / duration, clientY: rect.top + rect.height / 2 };
            let event: Event;
            try {
                const touch = new Touch({ identifier: 1, target: bar, ...point });
                const touches = eventType === 'touchend' ? [] : [touch];
                event = new TouchEvent(eventType, { bubbles: true, touches, targetTouches: touches, changedTouches: [touch] });
            } catch (_ignored) {
                // No Touch constructor in this engine: the same shape on a plain event
                event = new Event(eventType, { bubbles: true });
                Object.defineProperty(event, 'touches', { value: eventType === 'touchend' ? [] : [point] });
            }
            bar.dispatchEvent(event);
        }, [type, second, DURATION] as const);

        test('a drag after a tap shows the title at the finger, not over the hover time left by the tap', async ({ page }) => {
            await openCase(page, 'file');
            const box = await barBox(page);
            const timeTooltip = page.locator('.fluid_timeline_preview');

            // A tap at 10 s, then a mousemove that leaves the hover time showing
            await page.touchscreen.tap(box.x + box.width * 10 / DURATION, box.y + box.height / 2);
            await page.mouse.move(box.x + box.width * 12 / DURATION, box.y + box.height / 2);
            await expect(timeTooltip).toBeVisible();

            // Drag from 37.5 s to 40 s
            await touchAt(page, 'touchstart', 37.5);
            await touchAt(page, 'touchmove', 40);
            await expect(title(page)).toBeVisible();
            await expect(title(page)).toHaveText('Part two');

            // Centred on the finger and above the bar; the stale hover time is gone
            const titleBox = (await title(page).boundingBox())!;
            expect(Math.abs(titleBox.x + titleBox.width / 2 - (box.x + box.width * 40 / DURATION))).toBeLessThanOrEqual(2);
            expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(box.y);
            await expect(timeTooltip).toBeHidden();

            // It follows the finger across a gap, and hides on lift
            await touchAt(page, 'touchmove', 52);
            await expect(title(page)).toHaveText('Credits');
            const movedBox = (await title(page).boundingBox())!;
            expect(Math.abs(movedBox.x + movedBox.width / 2 - (box.x + box.width * 52 / DURATION))).toBeLessThanOrEqual(2);
            await touchAt(page, 'touchend', 52);
            await expect(title(page)).toBeHidden();
        });
    });

    test.describe('data clean-up', () => {
        const cases: Record<string, { chapters: object[]; gaps: number[] }> = {
            'out-of-order': { chapters: FIXTURE_CHAPTERS, gaps: [15, 30, 45] },
            'invalid': { chapters: FIXTURE_CHAPTERS, gaps: [15, 30, 45] },
            'clamp': { chapters: FIXTURE_CHAPTERS, gaps: [15, 30, 45] },
            'negative': { chapters: FIXTURE_CHAPTERS, gaps: [15, 30, 45] },
            'overlap-a': {
                chapters: [{ index: 0, title: 'A', startTime: 0, endTime: 30 }, { index: 1, title: 'B', startTime: 30, endTime: 50 }],
                gaps: [30, 50],
            },
            'overlap-b': { chapters: [{ index: 0, title: 'A', startTime: 0, endTime: 40 }], gaps: [40] },
            'overlap-c': {
                chapters: [{ index: 0, title: 'A', startTime: 20, endTime: 30 }, { index: 1, title: 'B', startTime: 30, endTime: 50 }],
                gaps: [20, 30, 50],
            },
            'overlap-d': { chapters: [{ index: 0, title: 'A', startTime: 20, endTime: 50 }], gaps: [20, 50] },
            'starts-at-10': {
                chapters: [{ index: 0, title: 'Intro', startTime: 10, endTime: 15 }, ...FIXTURE_CHAPTERS.slice(1)],
                gaps: [10, 15, 30, 45],
            },
        };

        for (const [caseName, expected] of Object.entries(cases)) {
            test(`${caseName}`, async ({ page }) => {
                const { errors } = await openCase(page, caseName);
                expect(await getChapters(page)).toEqual(expected.chapters);
                await expectGapsAt(page, expected.gaps);
                expect(errors).toEqual([]);
            });
        }

        test('nothing before the first chapter: no title, no current chapter', async ({ page }) => {
            await openCase(page, 'starts-at-10');
            await seekPaused(page, 5);
            expect(await getCurrentChapter(page)).toBeNull();

            await hoverAt(page, 5);
            await expect(page.locator('.fluid_timeline_preview')).toBeVisible();
            await expect(title(page)).toBeHidden();
        });

        test('a very large file draws only the first 500 chapters, without hanging the page', async ({ page }) => {
            // 50000 cues 2 ms apart (about 1.4 MB)
            const cues = Array.from({ length: 50000 }, (_, i) => {
                const time = (ms: number) => `${String(Math.floor(ms / 60000)).padStart(2, '0')}:` +
                    `${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
                return `${time(i * 2)} --> ${time(i * 2 + 2)}\nChapter ${i}\n`;
            });
            await page.route('**/chapters_routed.vtt', route => route.fulfill({
                status: 200, contentType: 'text/vtt', body: `WEBVTT\n\n${cues.join('\n')}`,
            }));

            const opened = await openCase(page, 'routed');
            await expectCapped(page, opened);
        });

        test('a very large list draws only the first 500 chapters, and is cleaned in linear time', async ({ page }) => {
            const opened = await openCase(page, 'many-list');
            await expectCapped(page, opened);

            // Clean-up alone, 50000 entries without end times (quadratic before: about 10 s)
            const elapsed = await page.evaluate(() => {
                const entries = Array.from({ length: 50000 }, (_, i) => ({ startTime: i * 0.002, title: `C${i}` }));
                const start = performance.now();
                (window as any).fluidPlayerDebug[0].internals.normalizeChapters(entries, 60);
                return performance.now() - start;
            });
            expect(elapsed).toBeLessThan(1000);
        });

        test('a chapter ending a hair before the duration ends at it, no stray gap at the end', async ({ page }) => {
            await openCase(page, 'file');
            const result = await page.evaluate(() => {
                const normalize = (window as any).fluidPlayerDebug[0].internals.normalizeChapters;
                const list = [{ startTime: 0, endTime: 30, title: 'A' }, { startTime: 30, endTime: 60, title: 'B' }];
                return {
                    rounding: normalize(list, 60.008),
                    shortOfEnd: normalize([{ startTime: 0, endTime: 59.5, title: 'A' }], 60),
                };
            });
            // 60 vs 60.008: the last chapter runs to the duration and only the chapter start is a gap
            expect(result.rounding.chapters[1].endTime).toBe(60.008);
            expect(result.rounding.gaps).toEqual([30]);
            // A real untitled stretch at the end is kept
            expect(result.shortOfEnd.gaps).toEqual([59.5]);
        });

        test('WebVTT format variants give the same chapters', async ({ page }) => {
            for (const caseName of ['formats-bom-crlf', 'formats-hours', 'formats-multiline']) {
                await openCase(page, caseName);
                expect(await getChapters(page), caseName).toEqual(FIXTURE_CHAPTERS);
            }
        });
    });

    test('titles are plain text, never HTML', async ({ page }) => {
        await openCase(page, 'html');

        // Markup in a list title shows as text: no element is created from it
        await hoverAt(page, 22.5);
        await expect(title(page)).toHaveText('<b data-marker="1">Part one</b>');
        expect(await title(page).locator('b').count()).toBe(0);
        expect(await page.locator(`${WRAPPER} [data-marker]`).count()).toBe(0);

        // WebVTT tags are removed and entities decoded
        await openCase(page, 'html-file');
        expect((await getChapters(page)).map((chapter: any) => chapter.title))
            .toEqual(['Intro', 'Part one', 'Part & two', 'Credits']);
        await hoverAt(page, 22.5);
        await expect(title(page)).toHaveText('Part one');
        expect(await title(page).locator('b').count()).toBe(0);
    });

    // Guard: passes on master too. Without the option, nothing changes on the bar and nothing is requested
    test('without the option the progress bar is unchanged and no file is requested', async ({ page }) => {
        const { vttRequests } = await openCase(page, 'none', false);
        await page.waitForTimeout(500);

        await expect(page.locator('.fluid_chapters')).toHaveCount(0);
        await expect(page.locator('.fluid_chapter_title')).toHaveCount(0);
        await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);
        expect(await page.locator(BAR).evaluate(bar => (bar as HTMLElement).getAttribute('style'))).toBeNull();
        expect(await page.evaluate(() => (window as any).fluidPlayerDebug[0].internals.displayOptions.layoutControls.chapters))
            .toBeFalsy();
        expect(vttRequests).toHaveLength(0);
    });

    test.describe('errors: no chapters, playback unaffected', () => {
        const expectNoChapters = async (page: Page, opened: Opened, debugText: string) => {
            await expect(page.locator('.fluid_chapter_gap')).toHaveCount(0);
            await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);
            expect(await getChapters(page)).toEqual([]);
            expect(await getCurrentChapter(page)).toBeNull();

            // The video still plays
            await startPlayback(page);
            const start = await getVideoCurrentTime(page.locator('video'));
            await expect.poll(() => getVideoCurrentTime(page.locator('video'))).toBeGreaterThan(start + 0.5);

            await expect(page.locator('.fluid_chapter_gap')).toHaveCount(0);
            expect(await chapterEvents(page)).toEqual([]);
            // WebKit reports a blocked CORS request as a page error, even for a bare XHR: not an uncaught error
            expect(opened.errors.filter(error => !/due to access control checks/.test(error.message))).toEqual([]);
            expect(opened.consoleLines.some(line => line.includes(debugText)), debugText).toBe(true);
        };

        const settle = (page: Page) => page.waitForFunction(() => {
            const status = (window as any).fluidPlayerDebug[0].internals.chaptersState.status;
            return status === 'failed' || status === 'off';
        });

        const simpleCases: Record<string, string> = {
            '404': 'could not load the chapters file',
            'no-header': 'no WEBVTT signature',
            'no-cues': 'no valid chapters in the file',
            'empty-list': 'no valid chapters in the list',
            'all-invalid': 'no valid chapters in the list',
            'malformed-true': 'layoutControls.chapters ignored',
            'malformed-list-string': 'layoutControls.chapters ignored',
            'malformed-empty': 'layoutControls.chapters ignored',
            'malformed-file-empty': 'layoutControls.chapters ignored',
        };

        for (const [caseName, debugText] of Object.entries(simpleCases)) {
            test(caseName, async ({ page }) => {
                const opened = await openCase(page, caseName, false);
                await settle(page);
                await expectNoChapters(page, opened, debugText);
            });
        }

        test('network error', async ({ page }) => {
            await page.route('**/chapters_routed.vtt', route => route.abort());
            const opened = await openCase(page, 'routed', false);
            await settle(page);
            await expectNoChapters(page, opened, 'could not load the chapters file');
        });

        test('CORS error', async ({ page }) => {
            // The file on 127.0.0.1 while the page is on localhost: another origin without Access-Control-Allow-Origin.
            // (page.route can't be used here: Playwright lets fulfilled responses through CORS.)
            const opened = await openCase(page, 'cors-blocked', false);
            await settle(page);
            await expectNoChapters(page, opened, 'could not load the chapters file');
        });

        test('no answer within 5 seconds, and a late answer draws nothing', async ({ page }) => {
            test.slow();
            await page.route('**/chapters_routed.vtt', async (route) => {
                await new Promise(resolve => setTimeout(resolve, 6000));
                await route.fulfill({ status: 200, contentType: 'text/vtt', body: CHAPTERS_VTT }).catch(() => undefined);
            });
            const opened = await openCase(page, 'routed', false);
            const loadStart = Date.now();
            await settle(page);
            // Timed out at about 5 s, not earlier
            expect(Date.now() - loadStart).toBeGreaterThan(3500);

            await page.waitForTimeout(10000 - (Date.now() - loadStart));
            expect(await page.evaluate(() => (window as any).fluidPlayerDebug[0].internals.chaptersState.status)).toBe('failed');
            await expectNoChapters(page, opened, 'the chapters file');
        });
    });

    test('a file answered in time draws, even when the WebVTT parser takes longer than 5 seconds to load', async ({ page }) => {
        test.slow();
        let fileAnsweredAt = 0;
        let parserAnsweredAt = 0;
        await page.route('**/chapters_routed.vtt', async (route) => {
            await route.fulfill({ status: 200, contentType: 'text/vtt', body: CHAPTERS_VTT });
            fileAnsweredAt = Date.now();
        });
        await page.route(/\/webvtt\.[^/]*\.js(\?|$)/, async (route) => {
            await new Promise(resolve => setTimeout(resolve, 6000));
            parserAnsweredAt = Date.now();
            await route.continue().catch(() => undefined);
        });

        await openCase(page, 'routed', false);
        await page.waitForFunction(() => ['shown', 'failed']
            .includes((window as any).fluidPlayerDebug[0].internals.chaptersState.status), undefined, { timeout: 20000 });

        // The file came at once, the parser only after the 5 s timeout
        expect(fileAnsweredAt).toBeGreaterThan(0);
        expect(parserAnsweredAt - fileAnsweredAt).toBeGreaterThan(5000);
        expect(await getChapters(page)).toEqual(FIXTURE_CHAPTERS);
        await expectGapsAt(page, [15, 30, 45]);
    });

    test('a file from another origin with CORS loads without credentials', async ({ page, context }) => {
        // The browser would send this cookie if the request were made with credentials
        await context.addCookies([{ name: 'session', value: 'secret', domain: 'chapters-cross-origin.test', path: '/' }]);
        await page.route('http://chapters-cross-origin.test/**', route => route.fulfill({
            status: 200, contentType: 'text/vtt', body: CHAPTERS_VTT, headers: { 'Access-Control-Allow-Origin': '*' },
        }));

        const { chapterRequests } = await openCase(page, 'cross-origin');
        expect(await getChapters(page)).toEqual(FIXTURE_CHAPTERS);
        expect(chapterRequests).toHaveLength(1);
        expect((await chapterRequests[0].allHeaders())['cookie']).toBeUndefined();
    });

    test.describe('linear ads', () => {
        const PLAYABLE_VAST = fs.readFileSync(path.join(__dirname, '../test/static/e2e/vast_error_playable.xml'), 'utf8');

        const expectChaptersBackAfterPreRollWithoutAd = async (page: Page) => {
            await page.waitForFunction(() => !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            await waitForVideoToPlay(page.locator('video'));
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            await expect(page.locator('.fluid_chapters')).toBeVisible();
            await page.mouse.move(0, 0);
            await expectGapsAt(page, [15, 30, 45]);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
            expect((await getCurrentChapter(page)).title).toBe('Intro');
        };

        test('pre-roll: no gap from the click until the ad renders, while the VAST request is pending', async ({ page }) => {
            test.slow();
            let releaseVast: () => void = () => undefined;
            const vastHeld = new Promise<void>(resolve => { releaseVast = resolve; });
            await page.route('**/vast_preroll_routed.xml', async (route) => {
                await vastHeld;
                await route.fulfill({ status: 200, contentType: 'application/xml', body: PLAYABLE_VAST });
            });
            await openCase(page, 'preroll-routed');
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);

            // Record the bar on every frame from the click until the ad is rendered
            await page.evaluate(() => {
                const w = window as any;
                const bar = document.querySelector('.fluid_controls_progress_container') as HTMLElement;
                const holder = bar.querySelector('.fluid_chapters') as HTMLElement;
                w.barSamples = [];
                w.adRendered = false;
                const sample = () => {
                    const internals = w.fluidPlayerDebug[0].internals;
                    if (internals.vastOptions) {
                        w.adRendered = true;
                        return;
                    }
                    if (internals.isCurrentlyPlayingAd) {
                        w.barSamples.push({
                            chaptersOn: bar.classList.contains('fluid_chapters_on'),
                            holderVisible: holder.offsetParent !== null && getComputedStyle(holder).display !== 'none',
                        });
                    }
                    requestAnimationFrame(sample);
                };
                requestAnimationFrame(sample);
            });

            await page.locator(WRAPPER).click();
            await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd);
            // The VAST request is still held: the ad isn't rendered, the chapters are already hidden
            await page.waitForTimeout(800);
            expect(await page.evaluate(() => (window as any).fluidPlayerDebug[0].internals.vastOptions)).toBeNull();
            await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);
            await expect(page.locator('.fluid_chapters')).toBeHidden();

            releaseVast();
            await page.waitForFunction(() => (window as any).adRendered, undefined, { timeout: 15000 });
            const samples = await page.evaluate(() => (window as any).barSamples);
            expect(samples.length).toBeGreaterThan(5);
            expect(samples.filter((s: any) => s.chaptersOn || s.holderVisible)).toEqual([]);

            // Back after the ad, at the content positions
            await page.waitForFunction(() => !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
        });

        test('pre-roll request fails: chapters come back and the content plays', async ({ page }) => {
            await page.route('**/vast_preroll_routed.xml', route => route.abort());
            await openCase(page, 'preroll-routed');
            await page.locator(WRAPPER).click();
            await expectChaptersBackAfterPreRollWithoutAd(page);
        });

        test('pre-roll returns no ad: chapters come back and the content plays', async ({ page }) => {
            await openCase(page, 'preroll-empty');
            await page.locator(WRAPPER).click();
            await expectChaptersBackAfterPreRollWithoutAd(page);
        });

        test('pre-roll request times out: chapters come back and the content plays', async ({ page, browserName }) => {
            // Playwright's WebKit never fires the request timeout while a route holds the request
            test.skip(browserName === 'webkit', 'the XHR timeout does not fire on a held route in Playwright WebKit');
            test.slow();
            await page.route('**/vast_preroll_routed.xml', async (route) => {
                await new Promise(resolve => setTimeout(resolve, 8000));
                await route.fulfill({ status: 200, contentType: 'application/xml', body: PLAYABLE_VAST }).catch(() => undefined);
            });
            await openCase(page, 'preroll-routed');
            await page.locator(WRAPPER).click();
            await page.waitForTimeout(1000);
            await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);
            await expectChaptersBackAfterPreRollWithoutAd(page);
        });

        test('pre-roll: hidden during the ad, shown at the content positions after it', async ({ page }) => {
            test.slow();
            await openCase(page, 'preroll');
            await page.locator(WRAPPER).click();
            await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd);

            await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);
            await expect(page.locator('.fluid_chapters')).toBeHidden();
            expect(await getCurrentChapter(page)).toBeNull();
            // getChapters still describes the content
            expect(await getChapters(page)).toEqual(FIXTURE_CHAPTERS);

            const box = await barBox(page);
            await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
            await page.waitForTimeout(200);
            await expect(title(page)).toBeHidden();
            expect(await chapterEvents(page)).toEqual([]);

            await page.waitForFunction(() => !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            await waitForVideoToPlay(page.locator('video'));
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            await expect(page.locator('.fluid_chapters')).toBeVisible();
            // At the content's 60 s percentages, not the 5 s ad's
            await page.mouse.move(0, 0);
            await expectGapsAt(page, [15, 30, 45]);

            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
            const events = await chapterEvents(page);
            expect(events[0].isAd).toBe(false);
            expect(events[0].mediaSourceType).toBe('source');
        });

        test('mid-roll inside a chapter: no event during the ad or on resume, the ad still starts at 0:22', async ({ page }) => {
            test.slow();
            await openCase(page, 'midroll-22');
            const video = page.locator('video');
            await startPlayback(page);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
            await setVideoCurrentTime(video, 17);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro', 'Part one']);

            await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            // The ad started at 22 s of content time (the player resumes 1 s earlier)
            const resumeAt = await page.evaluate(() => (document.querySelector('video') as any).mainVideoCurrentTime);
            expect(resumeAt).toBeGreaterThanOrEqual(20.5);
            expect(resumeAt).toBeLessThan(22);

            await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);
            expect(await getCurrentChapter(page)).toBeNull();

            await page.waitForFunction(() => !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            await waitForVideoToPlay(video);
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            await expectGapsAt(page, [15, 30, 45]);
            expect((await getCurrentChapter(page)).title).toBe('Part one');

            // Resuming in "Part one" fires nothing; the next event is "Part two" at 0:30
            await page.waitForTimeout(500);
            expect(await eventTitles(page)).toEqual(['Intro', 'Part one']);
            await setPlaybackRate(page, 4);
            await expect.poll(() => eventTitles(page), { timeout: 15000 }).toEqual(['Intro', 'Part one', 'Part two']);

            const events = await chapterEvents(page);
            expect(events.every((event: any) => !event.isAd && event.mediaSourceType === 'source')).toBe(true);
            expect(events[2].time).toBeGreaterThanOrEqual(30);
        });

        test('mid-roll just after a chapter start: the chapter is not reported again when the content resumes before it', async ({ page }) => {
            test.slow();
            await openCase(page, 'midroll-15');
            const video = page.locator('video');
            await startPlayback(page);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
            await setVideoCurrentTime(video, 9);

            await expect.poll(() => isPlayingAd(page), { timeout: 20000 }).toBe(true);
            expect(await eventTitles(page)).toEqual(['Intro', 'Part one']);
            await expect.poll(() => isPlayingAd(page), { timeout: 20000 }).toBe(false);

            await expect.poll(() => getVideoCurrentTime(video), { timeout: 15000 }).toBeGreaterThan(16);
            expect(await eventTitles(page)).toEqual(['Intro', 'Part one']);
            await setVideoCurrentTime(video, 31);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro', 'Part one', 'Part two']);
        });

        test('mid-roll just after a chapter start: a seek right after the ad is still reported', async ({ page }) => {
            test.slow();
            await openCase(page, 'midroll-15');
            const video = page.locator('video');
            await startPlayback(page);
            await setVideoCurrentTime(video, 9);
            await expect.poll(() => isPlayingAd(page), { timeout: 20000 }).toBe(true);

            // As soon as the chapters are back, while the content is still before the chapter start
            const resumedAt = await page.evaluate(() => new Promise<number>((resolve) => {
                const element = document.querySelector('video') as HTMLVideoElement;
                const check = () => {
                    if (!document.querySelector('.fluid_chapters_on')) {
                        requestAnimationFrame(check);
                        return;
                    }
                    const time = element.currentTime;
                    element.pause();
                    element.currentTime = 5;
                    resolve(time);
                };
                check();
            }));
            expect(resumedAt).toBeLessThan(14.5);
            await expect.poll(async () => (await eventTitles(page)).slice(-2)).toEqual(['Part one', 'Intro']);
        });

        test('after a mid-roll, a seek back while the content is still reloading is reported', async ({ page }) => {
            test.slow();
            await openCase(page, 'midroll-22');
            const video = page.locator('video');
            await startPlayback(page);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
            await setVideoCurrentTime(video, 17);
            await expect.poll(() => isPlayingAd(page), { timeout: 20000 }).toBe(true);

            // Seek right after the player's own resume seek, before the content has any data
            const chaptersShownAtSeek = await page.evaluate(() => new Promise<boolean>((resolve) => {
                const element = document.querySelector('video') as HTMLVideoElement;
                const onSeeking = () => {
                    if (element.duration < 30) {
                        return; // still the ad
                    }
                    element.removeEventListener('seeking', onSeeking);
                    resolve(!!document.querySelector('.fluid_chapters_on'));
                    element.currentTime = 5;
                };
                element.addEventListener('seeking', onSeeking);
            }));
            expect(chaptersShownAtSeek).toBe(false);

            await expect.poll(() => eventTitles(page)).toEqual(['Intro', 'Part one', 'Intro']);
            expect((await getCurrentChapter(page)).title).toBe('Intro');
        });

        test('a seek before a pre-roll without an ad: the content restarts at 0 and its chapters are reported', async ({ page }) => {
            test.slow();
            await openCase(page, 'preroll-empty');
            const video = page.locator('video');
            await clickBarAt(page, 35);
            await expect.poll(() => eventTitles(page)).toEqual(['Part two']);

            await startPlayback(page);
            await expect.poll(() => eventTitles(page), { timeout: 15000 }).toEqual(['Part two', 'Intro']);
            expect(await getVideoCurrentTime(video)).toBeLessThan(15);
        });

        test('a chapters file arriving while a VPAID mid-roll is still loading stays hidden during the ad', async ({ page }) => {
            test.slow();
            let releaseFile: () => void = () => undefined;
            const fileHeld = new Promise<void>(resolve => { releaseFile = resolve; });
            await page.route('**/static/e2e/chapters.vtt', async (route) => {
                await fileHeld;
                await route.continue().catch(() => undefined);
            });
            let releaseAd: () => void = () => undefined;
            const adHeld = new Promise<void>(resolve => { releaseAd = resolve; });
            await page.route('**/vpaid_lifecycle_ad.js', async (route) => {
                await adHeld;
                await route.continue().catch(() => undefined);
            });

            await openCase(page, 'vpaid-midroll', false);
            await startPlayback(page);
            await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.vastOptions, undefined, { timeout: 10000 });
            releaseFile();
            await expect.poll(async () => (await getChapters(page)).length).toBe(4);
            expect(await isPlayingAd(page)).toBe(false);
            await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);

            releaseAd();
            await expect.poll(() => isPlayingAd(page), { timeout: 10000 }).toBe(true);
            await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);

            // Back with the content
            await expect.poll(() => isPlayingAd(page), { timeout: 20000 }).toBe(false);
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
        });

        test('a mid-roll starting under a still pointer hides the title and the hover time', async ({ page }) => {
            test.slow();
            await openCase(page, 'midroll-22');
            const timeTooltip = page.locator('.fluid_timeline_preview');
            await startPlayback(page);
            await setVideoCurrentTime(page.locator('video'), 17);

            // Over the played part
            await hoverAt(page, 10);
            await expect(title(page)).toBeVisible();
            await expect(timeTooltip).toBeVisible();

            await expect.poll(() => isPlayingAd(page), { timeout: 20000 }).toBe(true);
            await expect(title(page)).toBeHidden();
            await expect(timeTooltip).toBeHidden();
        });

        test('after a mid-roll, chapters wait until the reloaded content is ready', async ({ page }) => {
            test.slow();
            // Once the ad has started, the content media is held for 2 s when it reloads (as with a remote video)
            let holdContent = false;
            await page.route('**/static/media/content_60s.mp4*', async (route) => {
                if (holdContent) {
                    await new Promise(resolve => setTimeout(resolve, 2000));
                }
                await route.continue().catch(() => undefined);
            });

            await openCase(page, 'midroll-22');
            const video = page.locator('video');
            await startPlayback(page);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
            await setVideoCurrentTime(video, 17);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro', 'Part one']);

            await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            holdContent = true;

            // Record the bar on every frame once the ad is over
            await page.evaluate(() => {
                const w = window as any;
                const bar = document.querySelector('.fluid_controls_progress_container') as HTMLElement;
                const holder = bar.querySelector('.fluid_chapters') as HTMLElement;
                const media = document.querySelector('video') as HTMLVideoElement;
                w.afterAdSamples = [];
                const sample = () => {
                    if (!w.fluidPlayerDebug[0].internals.isCurrentlyPlayingAd) {
                        w.afterAdSamples.push({
                            chaptersOn: bar.classList.contains('fluid_chapters_on'),
                            holderVisible: getComputedStyle(holder).display !== 'none',
                            contentReady: media.readyState >= 2 && !media.seeking,
                        });
                    }
                    if (w.afterAdSamples.length < 2000) {
                        requestAnimationFrame(sample);
                    }
                };
                requestAnimationFrame(sample);
            });

            await page.waitForFunction(() => !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/, { timeout: 15000 });
            await waitForVideoToPlay(video);

            const samples = await page.evaluate(() => (window as any).afterAdSamples);
            const whileNotReady = samples.filter((sample: any) => !sample.contentReady);
            // The held reload really left a window where the content wasn't ready
            expect(whileNotReady.length).toBeGreaterThan(5);
            // No chapter gap during that window
            expect(whileNotReady.filter((sample: any) => sample.chaptersOn || sample.holderVisible)).toEqual([]);

            // Back once ready, at the content positions; no event on resume in the same chapter
            await page.mouse.move(0, 0);
            await expectGapsAt(page, [15, 30, 45]);
            expect((await getCurrentChapter(page)).title).toBe('Part one');
            expect(await eventTitles(page)).toEqual(['Intro', 'Part one']);
        });

        test('a chapters file arriving while the content reloads after a pre-roll waits for the content', async ({ page }) => {
            test.slow();
            // The file is held until the (3 s) pre-roll ends, inside its 5 s load timeout; the content reload after
            // the ad is held for 2 s, so the file lands while the bar and time still show the ad's
            let releaseFile: () => void = () => undefined;
            const fileHeld = new Promise<void>(resolve => { releaseFile = resolve; });
            await page.route('**/static/e2e/chapters.vtt', async (route) => {
                await fileHeld;
                await route.continue().catch(() => undefined);
            });
            let holdContent = false;
            await page.route('**/static/media/content_60s.mp4*', async (route) => {
                if (holdContent) {
                    await new Promise(resolve => setTimeout(resolve, 2000));
                }
                await route.continue().catch(() => undefined);
            });

            // The 5 s library ad is longer than the file's 5 s load timeout: use the 3 s pod ad
            const shortAd = fs.readFileSync(path.join(__dirname, '../test/static/e2e/vast_error_playable.xml'), 'utf8')
                .replace('/static/media/ad_5s.mp4', '/static/media/ad_pod_1of3.mp4');
            expect(shortAd).toContain('ad_pod_1of3.mp4');
            await page.route('**/vast_preroll_routed.xml',
                route => route.fulfill({ status: 200, contentType: 'application/xml', body: shortAd }));
            await openCase(page, 'preroll-routed', false);
            await page.locator(WRAPPER).click();
            await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.vastOptions,
                undefined, { timeout: 10000 });
            holdContent = true;

            // Record the bar every 16 ms once the ad is over (a timer: animation frames can stop while the media
            // has nothing to show)
            await page.evaluate(() => {
                const w = window as any;
                const bar = document.querySelector('.fluid_controls_progress_container') as HTMLElement;
                const media = document.querySelector('video') as HTMLVideoElement;
                w.afterAdSamples = [];
                const timer = setInterval(() => {
                    if (!w.fluidPlayerDebug[0].internals.isCurrentlyPlayingAd) {
                        const holder = bar.querySelector('.fluid_chapters') as HTMLElement | null;
                        w.afterAdSamples.push({
                            chaptersDrawn: !!holder,
                            chaptersOn: bar.classList.contains('fluid_chapters_on'),
                            holderVisible: !!holder && getComputedStyle(holder).display !== 'none',
                            contentReady: media.readyState >= 2 && !media.seeking,
                        });
                    }
                    if (w.afterAdSamples.length >= 2000) {
                        clearInterval(timer);
                    }
                }, 16);
            });

            await page.waitForFunction(() => !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            releaseFile();
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/, { timeout: 15000 });
            // Read the samples once the content plays, so they cover the whole reload window
            await waitForVideoToPlay(page.locator('video'));
            await page.waitForFunction(() => {
                const media = document.querySelector('video') as HTMLVideoElement;
                return media.readyState >= 2 && !media.seeking;
            });

            const samples = await page.evaluate(() => (window as any).afterAdSamples);
            const drawnWhileNotReady = samples.filter((sample: any) => sample.chaptersDrawn && !sample.contentReady);
            // The file really arrived while the content wasn't ready yet
            expect(drawnWhileNotReady.length).toBeGreaterThan(5);
            // No chapter gap during that window
            expect(drawnWhileNotReady.filter((sample: any) => sample.chaptersOn || sample.holderVisible)).toEqual([]);

            // Back once ready, from the first chapter
            await page.mouse.move(0, 0);
            await expectGapsAt(page, [15, 30, 45]);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
        });

        test('post-roll: hidden during the ad, shown again on the ended video', async ({ page }) => {
            test.slow();
            await openCase(page, 'postroll');
            const video = page.locator('video');
            await startPlayback(page);
            await setVideoCurrentTime(video, DURATION - 4);

            await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);
            await expect(page.locator('.fluid_chapters')).toBeHidden();

            await page.waitForFunction(() => !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd,
                undefined, { timeout: 20000 });
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            await expect(page.locator('.fluid_chapters')).toBeVisible();
            await expectGapsAt(page, [15, 30, 45]);
            expect((await chapterEvents(page)).every((event: any) => !event.isAd)).toBe(true);
        });

        // Records the bar on every frame and on each media source change, until stopped
        const recordBar = (page: Page) => page.evaluate(() => {
            const w = window as any;
            const bar = document.querySelector('.fluid_controls_progress_container') as HTMLElement;
            const video = document.querySelector('video') as HTMLVideoElement;
            w.barSamples = [];
            w.recordBar = true;
            const sample = (why: string) => {
                const internals = w.fluidPlayerDebug[0].internals;
                const holder = bar.querySelector('.fluid_chapters') as HTMLElement;
                const vpaid = internals.vpaidAdUnit;
                w.barSamples.push({
                    why,
                    src: video.currentSrc.replace(location.origin, ''),
                    ad: internals.isCurrentlyPlayingAd,
                    vpaidLinear: !!(vpaid && vpaid.getAdLinear()),
                    chaptersOn: bar.classList.contains('fluid_chapters_on'),
                    holderVisible: getComputedStyle(holder).display !== 'none',
                    currentChapter: w.fluidPlayerDebug[0].instance.getCurrentChapter(),
                });
            };
            const frame = () => {
                if (w.recordBar) {
                    sample('frame');
                    requestAnimationFrame(frame);
                }
            };
            ['loadstart', 'loadedmetadata', 'playing'].forEach(name => video.addEventListener(name, () => {
                if (w.recordBar) {
                    sample(name);
                }
            }));
            requestAnimationFrame(frame);
        });

        const stopRecordingBar = (page: Page) => page.evaluate(() => {
            (window as any).recordBar = false;
            return (window as any).barSamples;
        });

        test('ad pod: hidden during both ads and between them, back on the content', async ({ page }) => {
            test.slow();
            // Two 3 s ads in sequence, each with its own media file, so the switch between them is visible
            const pod = fs.readFileSync(path.join(__dirname, '../test/static/e2e/vast_ad_pod_linear.xml'), 'utf8');
            expect(pod).toContain('ad_pod_1of3.mp4');
            expect(pod).toContain('ad_pod_2of3.mp4');
            await page.route('**/vast_preroll_routed.xml',
                route => route.fulfill({ status: 200, contentType: 'application/xml', body: pod }));
            await openCase(page, 'preroll-routed');
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);

            await recordBar(page);
            await page.locator(WRAPPER).click();
            await page.waitForFunction(() => /ad_pod_2of3/.test(document.querySelector('video')!.currentSrc),
                undefined, { timeout: 20000 });
            await page.waitForFunction(() => /content_60s/.test(document.querySelector('video')!.currentSrc) &&
                !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd, undefined, { timeout: 20000 });
            await waitForVideoToPlay(page.locator('video'));
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            const samples = await stopRecordingBar(page);

            const firstAd = samples.filter((s: any) => /ad_pod_1of3\.mp4$/.test(s.src));
            const secondAd = samples.filter((s: any) => /ad_pod_2of3\.mp4$/.test(s.src));
            expect(firstAd.length).toBeGreaterThan(5);
            expect(secondAd.length).toBeGreaterThan(5);
            // The second ad's source change was seen, with the chapters still hidden
            expect(secondAd.some((s: any) => s.why === 'loadstart')).toBe(true);
            const adSamples = samples.filter((s: any) => /ad_pod_/.test(s.src));
            expect(adSamples.filter((s: any) => s.chaptersOn || s.holderVisible)).toEqual([]);

            await page.mouse.move(0, 0);
            await expectGapsAt(page, [15, 30, 45]);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
            expect((await chapterEvents(page)).every((event: any) => !event.isAd)).toBe(true);
        });

        test('VPAID linear ad: hidden during the ad, back on the content', async ({ page }) => {
            test.slow();
            await openCase(page, 'vpaid-linear');
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);

            // Sampled on every frame from the click, so a brief flash during the ~1.5 s creative is caught, and
            // nothing depends on reaching a one-shot check before the ad ends
            await recordBar(page);
            await page.locator(WRAPPER).click();
            await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].internals.vpaidAdUnit,
                undefined, { timeout: 15000 });
            await page.waitForFunction(() => /content_60s/.test(document.querySelector('video')!.currentSrc) &&
                !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd, undefined, { timeout: 20000 });
            await waitForVideoToPlay(page.locator('video'));
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            const samples = await stopRecordingBar(page);

            const adSamples = samples.filter((s: any) => s.ad || s.vpaidLinear);
            expect(adSamples.filter((s: any) => s.vpaidLinear).length).toBeGreaterThan(5);
            expect(adSamples.filter((s: any) => s.chaptersOn || s.holderVisible || s.currentChapter !== null)).toEqual([]);
            // The ad ended and the content took over while recording
            expect(samples[samples.length - 1].ad).toBe(false);

            await page.mouse.move(0, 0);
            await expectGapsAt(page, [15, 30, 45]);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);
            expect((await chapterEvents(page)).every((event: any) => !event.isAd)).toBe(true);
        });

        test('a non-linear VPAID ad that switches to linear: hidden from the switch, back on the content', async ({ page }) => {
            test.slow();
            await openCase(page, 'vpaid-nonlinear');
            await page.route('http://www.example.com/**', route => route.abort());
            await startPlayback(page);
            await page.waitForFunction(() => {
                const internals = (window as any).fluidPlayerDebug[0].internals;
                return internals.vpaidAdUnit && internals.domRef.wrapper.querySelector('.fluid_vpaidNonLinear_ad') &&
                    internals.domRef.player.currentTime > 0.5;
            }, undefined, { timeout: 20000 });

            // Non-linear: the content plays with its chapters
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            await expectGapsAt(page, [15, 30, 45]);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);

            await recordBar(page);
            // The creative turns itself linear (AdLinearChange) and plays its own 5 s video in the player
            await page.evaluate(() => (window as any).fluidPlayerDebug[0].internals.vpaidAdUnit.linearButtonClick_());
            expect(await isPlayingAd(page)).toBe(true);
            await expect(page.locator(BAR)).not.toHaveClass(/fluid_chapters_on/);
            await expect(page.locator('.fluid_chapters')).toBeHidden();
            expect(await getCurrentChapter(page)).toBeNull();
            // The played bar shows the ad colour, not the content's painted over it
            const adColour = await page.evaluate(() => {
                const current = document.querySelector('.fluid_controls_currentprogress') as HTMLElement;
                // The inline colour as the engine computes it ('white' and 'rgb(255, 255, 255)' are the same colour)
                const probe = document.createElement('div');
                probe.style.backgroundColor = current.style.backgroundColor;
                document.body.appendChild(probe);
                const inline = current.style.backgroundColor && getComputedStyle(probe).backgroundColor;
                probe.remove();
                return {
                    inline,
                    computed: getComputedStyle(current).backgroundColor,
                    before: getComputedStyle(current, '::before').content,
                };
            });
            expect(adColour.inline).not.toBe('');
            expect(adColour.computed).toBe(adColour.inline);
            expect(adColour.before).toBe('none');

            await hoverAt(page, 37.5);
            await page.waitForTimeout(200);
            await expect(title(page)).toBeHidden();

            // The ad's video ends, AdStopped, the content resumes with its chapters
            await page.waitForFunction(() => /content_60s/.test(document.querySelector('video')!.currentSrc) &&
                !(window as any).fluidPlayerDebug[0].internals.isCurrentlyPlayingAd, undefined, { timeout: 20000 });
            await waitForVideoToPlay(page.locator('video'));
            await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
            const samples = await stopRecordingBar(page);
            const linearSamples = samples.filter((s: any) => s.vpaidLinear || /ad_5s\.mp4/.test(s.src));
            expect(linearSamples.length).toBeGreaterThan(5);
            expect(linearSamples.filter((s: any) => s.chaptersOn || s.holderVisible)).toEqual([]);

            await page.mouse.move(0, 0);
            await expectGapsAt(page, [15, 30, 45]);
            await hoverAt(page, 37.5);
            await expect(title(page)).toHaveText('Part two');
            expect((await chapterEvents(page)).every((event: any) => !event.isAd)).toBe(true);
            expect(await eventTitles(page)).toEqual(['Intro']);
        });
    });

    test('a non-linear ad keeps the chapters', async ({ page }) => {
        await openCase(page, 'nonlinear');
        await startPlayback(page);
        await expect(page.locator('.fluid_nonLinear_ad')).toBeVisible({ timeout: 15000 });

        await expect(page.locator(BAR)).toHaveClass(/fluid_chapters_on/);
        await expectGapsAt(page, [15, 30, 45]);
        await hoverAt(page, 37.5);
        await expect(title(page)).toHaveText('Part two');
    });

    test.describe('API', () => {
        test('getChapters returns a new copy on each call', async ({ page }) => {
            await openCase(page, 'file');

            const first = await page.evaluate(() => {
                const result = (window as any).fluidPlayerDebug[0].instance.getChapters();
                const copy = JSON.parse(JSON.stringify(result));
                result[0].title = 'Changed';
                result[1].startTime = 99;
                result.pop();
                return copy;
            });
            expect(first).toEqual(FIXTURE_CHAPTERS);
            expect(await getChapters(page)).toEqual(FIXTURE_CHAPTERS);
            expect(await page.evaluate(() => {
                const instance = (window as any).fluidPlayerDebug[0].instance;
                return instance.getChapters() !== instance.getChapters();
            })).toBe(true);
        });

        test('empty before ready, without the option, after an error and in VR', async ({ page }) => {
            await openCase(page, 'file');
            expect(await page.evaluate(() => (window as any).initialGetters)).toEqual({ chapters: [], current: null });

            for (const caseName of ['none', '404', 'vr']) {
                const opened = await openCase(page, caseName, false);
                await page.waitForTimeout(1000);
                expect(await getChapters(page), caseName).toEqual([]);
                expect(await getCurrentChapter(page), caseName).toBeNull();
                await expect(page.locator('.fluid_chapters'), caseName).toHaveCount(0);
                expect(opened.errors, caseName).toEqual([]);
            }
        });

        test('getCurrentChapter follows the content time', async ({ page }) => {
            await openCase(page, 'file');

            const titlesAt = [[5, 'Intro'], [18, 'Part one'], [34, 'Part two'], [50, 'Credits']] as const;
            for (const [second, expected] of titlesAt) {
                await seekPaused(page, second);
                expect((await getCurrentChapter(page))?.title, `${second}s`).toBe(expected);
            }

            // By playback
            await seekPaused(page, 13);
            await startPlayback(page);
            await page.waitForFunction(() => (document.querySelector('video') as HTMLVideoElement).currentTime > 15.5,
                undefined, { timeout: 10000 });
            expect((await getCurrentChapter(page))?.title).toBe('Part one');

            // In an untitled stretch
            await openCase(page, 'no-end');
            await seekPaused(page, 41);
            expect(await getCurrentChapter(page)).toBeNull();
        });

        test('chapterChange by playback: nothing while paused at the start, then once per chapter', async ({ page }) => {
            test.slow();
            await openCase(page, 'file');
            await page.waitForTimeout(3000);
            expect(await chapterEvents(page)).toEqual([]);

            await startPlayback(page);
            await setPlaybackRate(page, 4);
            await page.waitForFunction(() => (document.querySelector('video') as HTMLVideoElement).ended,
                undefined, { timeout: 40000 });
            await page.waitForTimeout(300);

            const events = await chapterEvents(page);
            expect(events.map((event: any) => event.chapter)).toEqual(FIXTURE_CHAPTERS);
            for (const event of events) {
                expect(event.isCustomEvent).toBe(true);
                expect(event.mediaSourceType).toBe('source');
                expect(event.time).toBeGreaterThanOrEqual(event.chapter.startTime);
            }
        });

        test('chapterChange fires for the current chapter as soon as a late file arrives', async ({ page }) => {
            await page.route('**/chapters_routed.vtt', async (route) => {
                await new Promise(resolve => setTimeout(resolve, 3000));
                await route.fulfill({ status: 200, contentType: 'text/vtt', body: CHAPTERS_VTT });
            });
            await openCase(page, 'routed', false);
            await startPlayback(page);
            expect(await chapterEvents(page)).toEqual([]);

            await expect.poll(() => eventTitles(page), { timeout: 10000 }).toEqual(['Intro']);
            // Fired once the file arrived, about 3 s into playback
            expect((await chapterEvents(page))[0].time).toBeGreaterThan(1.5);
        });

        test('chapterChange fires once when seeking before ever playing', async ({ page }) => {
            await openCase(page, 'file');
            await seekPaused(page, 25);
            await expect.poll(() => eventTitles(page)).toEqual(['Part one']);
            await page.waitForTimeout(500);
            expect(await eventTitles(page)).toEqual(['Part one']);
        });

        test('chapterChange by seek: one event per change, none within a chapter', async ({ page }) => {
            await openCase(page, 'file');
            const video = page.locator('video');

            for (const paused of [false, true]) {
                await page.goto('/chapters_e2e.html?case=file');
                await waitForDuration(page);
                await page.waitForFunction(() => (window as any).fluidPlayerDebug[0].instance.getChapters().length > 0);

                await page.locator('.fluid_button_play').click();
                await waitForVideoToPlay(video);
                if (paused) {
                    await page.locator('.fluid_button_pause').click();
                }
                await setVideoCurrentTime(video, 10);
                await expect.poll(() => eventTitles(page)).toEqual(['Intro']);

                // Click at 0:36
                await clickBarAt(page, 36);
                await expect.poll(() => eventTitles(page)).toEqual(['Intro', 'Part two']);

                // Right arrow from 0:10 to 0:20
                await setVideoCurrentTime(video, 10);
                await expect.poll(() => eventTitles(page)).toEqual(['Intro', 'Part two', 'Intro']);
                await page.keyboard.press('ArrowRight');
                await expect.poll(() => eventTitles(page)).toEqual(['Intro', 'Part two', 'Intro', 'Part one']);

                // "8" jumps to 80 % (0:48)
                await page.keyboard.press('8');
                await expect.poll(() => eventTitles(page))
                    .toEqual(['Intro', 'Part two', 'Intro', 'Part one', 'Credits']);

                // Within one chapter: nothing
                await setVideoCurrentTime(video, 22);
                await expect.poll(() => eventTitles(page))
                    .toEqual(['Intro', 'Part two', 'Intro', 'Part one', 'Credits', 'Part one']);
                await setVideoCurrentTime(video, 25);
                await page.waitForTimeout(700);
                expect(await eventTitles(page), paused ? 'paused' : 'playing')
                    .toEqual(['Intro', 'Part two', 'Intro', 'Part one', 'Credits', 'Part one']);
            }
        });

        test('no events on hover, and one per change across an untitled stretch', async ({ page }) => {
            test.slow();
            await openCase(page, 'no-end');
            await seekPaused(page, 5);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro']);

            for (const second of [5, 20, 35, 40, 50, 25, 10]) {
                await hoverAt(page, second);
            }
            await page.waitForTimeout(300);
            expect(await eventTitles(page)).toEqual(['Intro']);
            await page.mouse.move(0, 0);

            await seekPaused(page, 35);
            await expect.poll(() => eventTitles(page)).toEqual(['Intro', 'Part two']);
            await startPlayback(page);
            await setPlaybackRate(page, 2);
            await page.waitForFunction(() => (document.querySelector('video') as HTMLVideoElement).currentTime > 46,
                undefined, { timeout: 20000 });
            await page.waitForTimeout(300);

            expect(await eventTitles(page)).toEqual(['Intro', 'Part two', null, 'Credits']);
            const events = await chapterEvents(page);
            expect(events[2].time).toBeGreaterThanOrEqual(38);
            expect(events[3].time).toBeGreaterThanOrEqual(45);
        });
    });
});
