import { test, expect, Page } from '@playwright/test';

/**
 * Viewer interaction with a VPAID 2.0 linear ad: pause/resume, click-through, skip and the interaction events
 * the creative reports. The creative (test/static/e2e/vpaid_interaction_ad.js) plays a real 15s ad video.
 * The lifecycle without interaction is covered by ads_vpaid_lifecycle.spec.ts.
 */

const CONTENT_DURATION = 60;
const AD_DURATION = 15;
const VPAID_TIMEOUT = 3000; // the player's default vastOptions.vpaidTimeout

const wrapper = '#fluid_video_wrapper_fluid-player-e2e-case';

const getVpaidCalls = (page: Page): Promise<string[]> =>
    page.evaluate(() => (window as any).__vpaidCalls ?? []);

const videoState = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => ({
    paused: v.paused,
    duration: Math.round(v.duration),
}));

const adButton = (page: Page, id: string) => page.locator(`.fluid_vpaid_slot [data-vpaid-event="${id}"]`);

const count = (hits: string[], name: string) => hits.filter((hit) => hit === name).length;

/** Records the tracking URLs that get requested, then starts the ad */
async function startAd(page: Page): Promise<string[]> {
    const hits: string[] = [];
    await page.context().route('http://www.example.com/**', async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname.startsWith('/vpaid/')) {
            hits.push(pathname.replace('/vpaid/', ''));
        }
        await route.fulfill({ status: 200, contentType: 'text/html', body: '' });
    });

    await page.goto('/ads_vpaid_lifecycle.html?vastTag=/static/e2e/vpaid_interaction.xml');
    await page.locator(wrapper).click();
    await expect.poll(() => hits).toContain('start');
    expect(await videoState(page)).toEqual({ paused: false, duration: AD_DURATION });

    return hits;
}

test.describe('VPAID linear ad viewer interaction', () => {

    test('play/pause button should pause and resume the creative and track both', async ({ page }) => {
        const hits = await startAd(page);
        const playPause = page.locator('.fluid_control_playpause');

        await playPause.click();
        await expect.poll(() => hits).toContain('pause');
        expect(await getVpaidCalls(page)).toEqual(['startAd', 'pauseAd']);

        // A paused ad must survive the VPAID timeout, which is only meant for creatives that don't respond
        await page.waitForTimeout(VPAID_TIMEOUT + 500);
        expect(await videoState(page)).toEqual({ paused: true, duration: AD_DURATION });
        await expect(page.locator('.fluid_vpaid_slot')).toHaveCount(1);
        expect(count(hits, 'resume')).toBe(0);

        await playPause.click();
        await expect.poll(() => hits).toContain('resume');
        expect(await getVpaidCalls(page)).toEqual(['startAd', 'pauseAd', 'resumeAd']);
        expect(await videoState(page)).toEqual({ paused: false, duration: AD_DURATION });

        expect(count(hits, 'pause')).toBe(1);
        expect(count(hits, 'resume')).toBe(1);
    });

    test('AdClickThru with playerHandles should open the VAST ClickThrough, track the click and pause the ad', async ({ page, context }) => {
        const hits = await startAd(page);

        const popup = context.waitForEvent('page');
        await adButton(page, 'click-player-handles').click();
        await (await popup).waitForURL('http://www.example.com/landing');

        await expect.poll(() => hits).toContain('clickTracking');
        expect(await getVpaidCalls(page)).toEqual(['startAd', 'pauseAd']);
        expect(await videoState(page)).toEqual({ paused: true, duration: AD_DURATION });
        expect(count(hits, 'clickTracking')).toBe(1);
    });

    test('AdClickThru without playerHandles should track the click but leave opening the page to the creative', async ({ page, context }) => {
        const hits = await startAd(page);

        await adButton(page, 'click-ad-handles').click();
        await expect.poll(() => hits).toContain('clickTracking');
        expect(await getVpaidCalls(page)).toEqual(['startAd', 'pauseAd']);

        await page.waitForTimeout(500);
        expect(context.pages()).toHaveLength(1);
        expect(count(hits, 'clickTracking')).toBe(1);
    });

    test('AdClickThru with playerHandles and its own URL should open that URL instead of the VAST ClickThrough', async ({ page, context }) => {
        const hits = await startAd(page);

        const popupOpened = context.waitForEvent('page');
        await adButton(page, 'click-player-handles-own-url').click();
        const popup = await popupOpened;
        await expect.poll(() => popup.url()).toBe('http://www.example.com/ad-landing');

        await expect.poll(() => hits).toContain('clickTracking');
        expect(await getVpaidCalls(page)).toEqual(['startAd', 'pauseAd']);
        expect(await videoState(page)).toEqual({ paused: true, duration: AD_DURATION });
        expect(context.pages()).toHaveLength(2);
        expect(count(hits, 'clickTracking')).toBe(1);
    });

    test('AdClickThru with playerHandles and an invalid URL should open the VAST ClickThrough and still track the click', async ({ page, context }) => {
        const hits = await startAd(page);

        await adButton(page, 'click-player-handles-invalid-url').click();
        await expect.poll(() => hits).toContain('clickTracking');
        await expect.poll(() => context.pages().at(-1)!.url()).toBe('http://www.example.com/landing');

        expect(await getVpaidCalls(page)).toEqual(['startAd', 'pauseAd']);
        expect(await videoState(page)).toEqual({ paused: true, duration: AD_DURATION });
        expect(context.pages()).toHaveLength(2);
        expect(count(hits, 'clickTracking')).toBe(1);
    });

    test('AdClickThru without playerHandles should not open the URL the creative sends with it', async ({ page, context }) => {
        const hits = await startAd(page);

        await adButton(page, 'click-ad-handles-own-url').click();
        await expect.poll(() => hits).toContain('clickTracking');
        expect(await getVpaidCalls(page)).toEqual(['startAd', 'pauseAd']);

        await page.waitForTimeout(500);
        expect(context.pages()).toHaveLength(1);
        expect(count(hits, 'clickTracking')).toBe(1);
    });

    test('skip button should only skip after skipoffset, then call skipAd, track the skip and play the content', async ({ page }) => {
        const hits = await startAd(page);
        const skipButton = page.locator('.skip_button');

        await expect(skipButton).toHaveClass(/skip_button_disabled/);
        await skipButton.click();
        expect(await getVpaidCalls(page)).toEqual(['startAd']);

        await skipButton.locator('.js-skipHref').click();
        await expect.poll(() => hits).toContain('skip');
        await expect(page.locator('.fluid_vpaid_slot')).toHaveCount(0);
        await expect(skipButton).toHaveCount(0);
        await expect.poll(() => videoState(page), { timeout: 10000 }).toEqual({ paused: false, duration: CONTENT_DURATION });

        expect(await getVpaidCalls(page)).toEqual(['startAd', 'skipAd']);
        expect(count(hits, 'skip')).toBe(1);
        expect(count(hits, 'complete')).toBe(0);
    });

    test('interaction events reported by the creative should request the matching VAST tracking URLs', async ({ page }) => {
        const hits = await startAd(page);

        for (const [button, trackingEvent] of [
            ['accept-invitation', 'acceptInvitation'],
            ['minimize', 'collapse'],
            ['close', 'close'],
        ]) {
            expect(count(hits, trackingEvent)).toBe(0);
            await adButton(page, button).click();
            await expect.poll(() => count(hits, trackingEvent)).toBe(1);
        }

        // None of these end or pause the ad: that's up to the creative
        expect(await videoState(page)).toEqual({ paused: false, duration: AD_DURATION });
        expect(await getVpaidCalls(page)).toEqual(['startAd']);
    });
});
