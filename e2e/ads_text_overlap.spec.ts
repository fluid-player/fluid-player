import { test, expect, BrowserContext, Page } from '@playwright/test';
import { getVideoCurrentTime } from './functions/video';

/**
 * Position of the ad text, the call to action (CTA) and the skip button of a linear ad.
 *
 * IAB VAST 4.3: skipoffset "identifies when skip controls are made available to the end user" (3.8 Linear), so
 * nothing may cover the skip button. The skip URL is requested when the user activates the control (3.14.1), once.
 * VAST has no rule on where the ad text and the CTA go; they must not cover each other either.
 */

const SKIP_URL = 'http://www.example.com/text-overlap/skip';
const POSITIONS = ['top left', 'top right', 'bottom left', 'bottom right'];
const PAIRS = POSITIONS.flatMap((text) => POSITIONS.map((cta) => ({ text, cta })));

const TEXT = '.fluid_ad_playing';
const CTA = '.fluid_ad_cta';
const SKIP = '.skip_button';
const SKIP_LINK = '.js-skipHref';

// 16:9 player on a 393 px wide screen
const PHONE_PLAYER = { width: '339', height: '191' };

type Box = { x: number, y: number, width: number, height: number };

async function recordSkipRequests(context: BrowserContext): Promise<string[]> {
    const urls: string[] = [];
    await context.route('http://www.example.com/**', (route) => {
        if (route.request().url() === SKIP_URL) {
            urls.push(SKIP_URL);
        }
        return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
    });
    return urls;
}

/** Opens the page and waits until the ad plays and, if it is skippable, until it can be skipped */
async function startAd(page: Page, params: Record<string, string>): Promise<void> {
    await page.goto(`/ads_text_overlap.html?${new URLSearchParams(params)}`);
    await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
    await page.locator(TEXT).waitFor({ state: 'attached', timeout: 15000 });

    if (params.skippable === 'false') {
        await expect.poll(() => getVideoCurrentTime(page.locator('video')), { timeout: 15000 }).toBeGreaterThan(0);
        await expect(page.locator(SKIP)).toHaveCount(0);
    } else {
        await page.locator(SKIP_LINK).waitFor({ state: 'attached', timeout: 15000 });
    }
}

async function getBox(page: Page, selector: string): Promise<Box> {
    const box = await page.locator(selector).boundingBox();
    expect(box, `${selector} is displayed`).not.toBeNull();
    return box as Box;
}

async function expectNoOverlap(page: Page, selectors: string[]): Promise<void> {
    const overlaps: string[] = [];
    const boxes = await Promise.all(selectors.map((selector) => getBox(page, selector)));

    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b, j) => {
        const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        if (width > 0 && height > 0) {
            overlaps.push(`${selectors[i]} and ${selectors[i + 1 + j]}: ${Math.round(width)}x${Math.round(height)} px`);
        }
    }));

    expect(overlaps).toEqual([]);
}

/** Whether an element inside `selector` is the one that gets a click at this point of the page */
function isOnTop(page: Page, selector: string, x: number, y: number): Promise<boolean> {
    return page.evaluate(
        ([sel, left, top]) => !!document.elementFromPoint(left as number, top as number)?.closest(sel as string),
        [selector, x, y]
    );
}

/** The skip button is the top element over its whole box, and at the centre of its link */
async function expectSkipButtonNotCovered(page: Page): Promise<void> {
    const covered = await page.evaluate(([button, link]) => {
        const box = document.querySelector(button)!.getBoundingClientRect();
        const linkBox = document.querySelector(link)!.getBoundingClientRect();
        const points = [[linkBox.left + linkBox.width / 2, linkBox.top + linkBox.height / 2]];
        for (let x = box.left + 2; x < box.right; x += 4) {
            for (let y = box.top + 2; y < box.bottom; y += 4) {
                points.push([x, y]);
            }
        }
        const others = points
            .map(([x, y]) => document.elementFromPoint(x, y))
            .filter((element) => !element?.closest(button))
            .map((element) => element?.className ?? 'nothing');
        return [...new Set(others)];
    }, [SKIP, SKIP_LINK]);

    // Soft: the click that follows shows whether the ad can still be skipped
    expect.soft(covered, 'elements on top of the skip button').toEqual([]);
}

async function expectOneClickSkips(page: Page, skipRequests: string[]): Promise<void> {
    // Not locator.click(): it waits until nothing covers the link, so a covered link would time out
    const link = await getBox(page, SKIP_LINK);
    await page.mouse.click(link.x + link.width / 2, link.y + link.height / 2);

    await expect.poll(() => skipRequests.length, { message: 'skip requests' }).toBe(1);
    await expect(page.locator(`${SKIP}, ${TEXT}, ${CTA}`)).toHaveCount(0);

    await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) =>
        video.currentSrc.endsWith('/content_60s.mp4') && !video.paused && video.currentTime > 0
    ), { message: 'content plays', timeout: 15000 }).toBe(true);
    expect(skipRequests).toHaveLength(1);
}

test.describe('ad text, CTA and skip button in a 640x360 player', () => {
    for (const { text, cta } of PAIRS) {
        test(`no overlap: text ${text}, CTA ${cta}`, async ({ page, context }) => {
            await recordSkipRequests(context);
            await startAd(page, { adTextPosition: text, ctaPosition: cta });
            await expectNoOverlap(page, [TEXT, CTA, SKIP]);
        });
    }

    for (const cta of [...POSITIONS, 'none']) {
        test(`one click skips the ad: text bottom right, CTA ${cta}`, async ({ page, context }) => {
            const skipRequests = await recordSkipRequests(context);
            await startAd(page, { adTextPosition: 'bottom right', ctaPosition: cta });
            await expect(page.locator(CTA)).toHaveCount(cta === 'none' ? 0 : 1);
            await expectOneClickSkips(page, skipRequests);
        });
    }

    for (const position of POSITIONS) {
        test(`no overlap in an ad that isn't skippable: text and CTA ${position}`, async ({ page, context }) => {
            await recordSkipRequests(context);
            await startAd(page, { skippable: 'false', adTextPosition: position, ctaPosition: position });
            await expectNoOverlap(page, [TEXT, CTA]);
        });
    }

    test('the right-click menu opens on top of the skip button', async ({ page, context }) => {
        await recordSkipRequests(context);
        await startAd(page, {});

        const skip = await getBox(page, SKIP);
        const [x, y] = [skip.x + 5, skip.y + 5];
        await page.mouse.click(x, y, { button: 'right' });

        await expect(page.locator('.fluid_context_menu')).toBeVisible();
        expect(await isOnTop(page, '.fluid_context_menu', x + 10, y + 10)).toBe(true);
    });
});

test.describe('positions that must not change', () => {
    /** Distance in px from the edges of the player */
    async function getOffsets(page: Page, selector: string) {
        const player = await getBox(page, '#fluid_video_wrapper_fluid-player-e2e-case');
        const box = await getBox(page, selector);
        return {
            top: Math.round(box.y - player.y),
            left: Math.round(box.x - player.x),
            right: Math.round(player.x + player.width - box.x - box.width),
            bottom: Math.round(player.y + player.height - box.y - box.height),
        };
    }

    for (const { skippable, ctaBottom } of [
        { skippable: 'true', ctaBottom: 100 }, // above the skip button
        { skippable: 'false', ctaBottom: 50 },
    ]) {
        test(`default positions, skippable: ${skippable}`, async ({ page, context }) => {
            await recordSkipRequests(context);
            await startAd(page, { skippable });
            expect(await getOffsets(page, TEXT)).toMatchObject({ top: 34, left: 34 });
            expect(await getOffsets(page, CTA)).toMatchObject({ bottom: ctaBottom, right: 0 });
        });
    }

    test('text bottom right in an ad that isn\'t skippable', async ({ page, context }) => {
        await recordSkipRequests(context);
        await startAd(page, { skippable: 'false', adTextPosition: 'bottom right', ctaPosition: 'top left' });
        expect(await getOffsets(page, TEXT)).toMatchObject({ bottom: 50, right: 0 });
        expect(await getOffsets(page, CTA)).toMatchObject({ top: 34, left: 34 });
    });
});

test.describe('skip button in a phone-size player', () => {
    // hasTouch gives the player its mobile layout. Not isMobile: Firefox doesn't support it
    test.use({ viewport: { width: 393, height: 727 }, hasTouch: true });

    for (const { text, cta } of [...PAIRS, ...POSITIONS.map((position) => ({ text: position, cta: 'none' }))]) {
        test(`not covered, and one click skips: text ${text}, CTA ${cta}`, async ({ page, context }) => {
            const skipRequests = await recordSkipRequests(context);
            await startAd(page, { ...PHONE_PLAYER, adTextPosition: text, ctaPosition: cta });
            await expect(page.locator('.fluid_video_wrapper')).toHaveClass(/mobile/);
            await expectSkipButtonNotCovered(page);
            await expectOneClickSkips(page, skipRequests);
        });
    }

    test('not covered by a 40-character text bottom left, and one click skips', async ({ page, context }) => {
        const skipRequests = await recordSkipRequests(context);
        await startAd(page, {
            ...PHONE_PLAYER,
            adText: 'Advertisement: the video plays after it.',
            adTextPosition: 'bottom left',
            ctaPosition: 'none',
        });
        await expectSkipButtonNotCovered(page);
        await expectOneClickSkips(page, skipRequests);
    });
});
