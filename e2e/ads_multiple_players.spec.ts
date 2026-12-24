import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime, setVideoCurrentTime, waitForVideoToPlay } from './functions/video';

/**
 * Two players with ads on one page. Each player must only play, control and track its own ads.
 */
type Player = 'first' | 'second';

const LINEAR = '/static/vast_linear_e2e.xml'; // Ad of 5 seconds, can be skipped after 2
const OVERLAY = '/static/vast_nonlinear_e2e.xml'; // Shows for 6 seconds
const VPAID = '/static/e2e/vpaid_lifecycle.xml';
const TRACKING_BASE = 'http://www.example.com/';
const LINEAR_EVENTS = ['impression', 'start', 'firstQuartile', 'midpoint', 'thirdQuartile', 'complete'];

const AD = /\/ad_5s\.mp4$/;
const CONTENT = { first: /\/content_60s\.mp4$/, second: /\/content_360_30s\.mp4$/ };

test.describe('two players with ads on one page', () => {
    let tracking: Record<Player, string[]>;
    let vastRequests: Record<Player, number>;

    test.beforeEach(async ({ page, context }) => {
        console.log(`Running ${test.info().title}`);
        tracking = { first: [], second: [] };
        vastRequests = { first: 0, second: 0 };

        // Both players use the same VAST files. Put the player in the tracking and landing page URLs, to tell them apart
        await page.route(/\.xml\?player=/, async (route) => {
            const player = new URL(route.request().url()).searchParams.get('player') as Player;
            vastRequests[player]++;
            const response = await route.fetch();
            const body = (await response.text()).replaceAll(TRACKING_BASE, `${TRACKING_BASE}${player}/`)
                .replace('http://www.example.com ]]>', `${TRACKING_BASE}${player}/landing ]]>`);
            await route.fulfill({ response, body });
        });

        // On the context, so the landing pages are answered here too
        await context.route(`${TRACKING_BASE}**`, (route) => {
            const [player, ...event] = route.request().url().replace(TRACKING_BASE, '').split('/');
            tracking[player as Player].push(event.join('/'));
            return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
        });
    });

    const open = (page: Page, ads: Partial<Record<Player, { roll: string; vastTag: string; timer?: number }>>) => {
        const query = Object.entries(ads).map(([player, ad]) =>
            `${player}=${encodeURIComponent(JSON.stringify([{ ...ad, vastTag: `${ad.vastTag}?player=${player}` }]))}`);
        return page.goto(`/ads_multiple_players.html?${query.join('&')}`);
    };

    const wrapper = (page: Page, player: Player) => page.locator(`#fluid_video_wrapper_${player}`);
    const video = (page: Page, player: Player) => page.locator(`video#${player}`);
    const playPause = (page: Page, player: Player) =>
        wrapper(page, player).locator('.fluid_controls_container .fluid_control_playpause').click();
    const only = (player: Player, events: string[]) => tracking[player].filter((event) => events.includes(event));

    const waitForFile = async (page: Page, player: Player, file: RegExp) => {
        await expect.poll(
            () => video(page, player).evaluate((element: HTMLVideoElement) => element.currentSrc),
            { timeout: 15000 }
        ).toMatch(file);
        await waitForVideoToPlay(video(page, player));
    };
    const waitForContent = (page: Page, player: Player) => waitForFile(page, player, CONTENT[player]);

    const waitForTime = (page: Page, player: Player, time: number) =>
        expect.poll(() => getVideoCurrentTime(video(page, player)), { timeout: 15000 }).toBeGreaterThan(time);

    /** Start both players, and wait until both show their linear ad */
    const playBothAds = async (page: Page) => {
        await playPause(page, 'first');
        await playPause(page, 'second');
        await Promise.all([waitForFile(page, 'first', AD), waitForFile(page, 'second', AD)]);
    };

    test('should only request and play the ad of the player that is started', async ({ page }) => {
        await open(page, { first: { roll: 'preRoll', vastTag: LINEAR }, second: { roll: 'preRoll', vastTag: LINEAR } });
        await playPause(page, 'first');
        await waitForFile(page, 'first', AD);
        await expect(wrapper(page, 'first').locator('.skip_button')).toBeVisible();

        await waitForContent(page, 'first');
        expect(only('first', LINEAR_EVENTS)).toEqual(LINEAR_EVENTS);
        expect(vastRequests).toEqual({ first: 1, second: 0 });
        expect(tracking.second).toEqual([]);
        await expect(video(page, 'second')).toHaveJSProperty('paused', true);
        await expect(video(page, 'second')).toHaveJSProperty('currentTime', 0);
        await expect(wrapper(page, 'second').locator('.skip_button, .vast_clickthrough_layer')).toHaveCount(0);

        // The second player still has its own ad
        await playPause(page, 'second');
        await waitForFile(page, 'second', AD);
        await waitForContent(page, 'second');
        expect(only('second', LINEAR_EVENTS)).toEqual(LINEAR_EVENTS);
        expect(only('first', LINEAR_EVENTS)).toEqual(LINEAR_EVENTS);
        expect(vastRequests).toEqual({ first: 1, second: 1 });
    });

    test('should play and track two linear ads at the same time, each followed by its own content', async ({ page }) => {
        await open(page, { first: { roll: 'preRoll', vastTag: LINEAR }, second: { roll: 'preRoll', vastTag: LINEAR } });
        await playBothAds(page);

        await Promise.all([waitForContent(page, 'first'), waitForContent(page, 'second')]);
        for (const player of ['first', 'second'] as const) {
            expect(only(player, LINEAR_EVENTS)).toEqual(LINEAR_EVENTS);
            await expect(wrapper(page, player).locator('.skip_button, .vast_clickthrough_layer')).toHaveCount(0);
        }
    });

    test('should only skip the ad of the player whose skip button is clicked', async ({ page }) => {
        await open(page, { first: { roll: 'preRoll', vastTag: LINEAR }, second: { roll: 'preRoll', vastTag: LINEAR } });
        await playBothAds(page);
        await wrapper(page, 'first').locator('.js-skipHref').click();

        await waitForContent(page, 'first');
        expect(await video(page, 'second').evaluate((element: HTMLVideoElement) => element.currentSrc)).toMatch(AD);
        await expect(wrapper(page, 'second').locator('.skip_button')).toBeVisible();

        await waitForContent(page, 'second');
        expect(only('first', ['skip', 'complete'])).toEqual(['skip']);
        expect(only('second', ['skip', 'complete'])).toEqual(['complete']);
    });

    test('should open the landing page of the ad that is clicked, and only pause that ad', async ({ page, context }) => {
        await open(page, { first: { roll: 'preRoll', vastTag: LINEAR }, second: { roll: 'preRoll', vastTag: LINEAR } });
        await playBothAds(page);

        const popup = context.waitForEvent('page');
        await wrapper(page, 'second').locator('.vast_clickthrough_layer')
            .click({ position: { x: 100, y: 100 } }); // Next to the CTA button
        await expect.poll(async () => (await popup).url()).toBe(`${TRACKING_BASE}second/landing`);
        await (await popup).close();

        await expect(video(page, 'second')).toHaveJSProperty('paused', true);
        await expect.poll(() => only('second', ['click-tracking'])).toHaveLength(1);

        // The other ad plays to the end
        await waitForContent(page, 'first');
        expect(only('first', LINEAR_EVENTS)).toEqual(LINEAR_EVENTS);
        expect(only('first', ['click-tracking', 'landing', 'pause'])).toEqual([]);
        await expect(video(page, 'second')).toHaveJSProperty('paused', true);
        expect(only('second', ['complete'])).toEqual([]);
    });

    test('should only control the ad of the last clicked player with the keyboard', async ({ page }) => {
        await open(page, { first: { roll: 'preRoll', vastTag: LINEAR }, second: { roll: 'preRoll', vastTag: LINEAR } });
        await playBothAds(page);
        await waitForTime(page, 'second', 1.2);

        // The second player was clicked last
        await page.keyboard.press('m');
        await page.keyboard.press('Space');
        await expect(video(page, 'second')).toHaveJSProperty('paused', true);
        await expect(video(page, 'second')).toHaveJSProperty('muted', true);
        await expect(video(page, 'first')).toHaveJSProperty('muted', false);

        await waitForContent(page, 'first');
        expect(only('first', LINEAR_EVENTS)).toEqual(LINEAR_EVENTS);
        expect(only('first', ['mute', 'pause'])).toEqual([]);
        expect(only('second', ['mute', 'pause'])).toEqual(['mute', 'pause']);
    });

    test('should let the viewer seek in the content of one player during the ad of the other', async ({ page }) => {
        await open(page, { first: { roll: 'preRoll', vastTag: LINEAR } });
        await playPause(page, 'second');
        await waitForContent(page, 'second');
        await playPause(page, 'first');
        await waitForFile(page, 'first', AD);

        const progress = wrapper(page, 'second').locator('.fluid_controls_progress_container');
        const { width } = (await progress.boundingBox())!;
        await progress.click({ position: { x: width / 2, y: 5 } });
        await waitForTime(page, 'second', 14);
        expect(await getVideoCurrentTime(video(page, 'second'))).toBeLessThan(18);

        // The ad didn't move along
        expect(await getVideoCurrentTime(video(page, 'first'))).toBeLessThan(5);
        await waitForContent(page, 'first');
        expect(only('first', LINEAR_EVENTS)).toEqual(LINEAR_EVENTS);
    });

    test('should only close the overlay of the player whose close button is clicked', async ({ page }) => {
        await open(page, { first: { roll: 'preRoll', vastTag: OVERLAY }, second: { roll: 'preRoll', vastTag: OVERLAY } });
        const overlay = (player: Player) => wrapper(page, player).locator('.fluid_nonLinear_ad');
        await playPause(page, 'first');
        await playPause(page, 'second');
        await expect(overlay('first')).toBeVisible();
        await expect(overlay('second')).toBeVisible();

        await wrapper(page, 'first').locator('.close_button').click();
        await expect(overlay('first')).toHaveCount(0);
        await expect(overlay('second')).toBeVisible();

        // The other one stays for its own 6 seconds
        await expect(overlay('second')).toHaveCount(0, { timeout: 10000 });
        expect(only('first', ['nonlinear/impression', 'nonlinear/close', 'nonlinear/complete']))
            .toEqual(['nonlinear/impression', 'nonlinear/close']);
        expect(only('second', ['nonlinear/impression', 'nonlinear/close', 'nonlinear/complete']))
            .toEqual(['nonlinear/impression', 'nonlinear/complete']);
    });

    test('should play each midRoll at the time of its own player', async ({ page }) => {
        test.setTimeout(60000);
        await open(page, {
            first: { roll: 'midRoll', vastTag: LINEAR, timer: 5 },
            second: { roll: 'midRoll', vastTag: LINEAR, timer: 22 },
        });
        await playPause(page, 'first');
        await playPause(page, 'second');
        await waitForFile(page, 'first', AD);

        // The content of the second player continues without an ad
        await waitForContent(page, 'first');
        expect(await video(page, 'second').evaluate((element: HTMLVideoElement) => element.currentSrc))
            .toMatch(CONTENT.second);
        await expect(video(page, 'second')).toHaveJSProperty('paused', false);
        expect(vastRequests).toEqual({ first: 1, second: 0 });

        // The VAST is requested 5 seconds before the ad
        await setVideoCurrentTime(video(page, 'second'), 16);
        await waitForFile(page, 'second', AD);
        const resumedAt = await getVideoCurrentTime(video(page, 'first'));
        await waitForContent(page, 'second');
        expect(await getVideoCurrentTime(video(page, 'first'))).toBeGreaterThan(resumedAt);
        expect(vastRequests).toEqual({ first: 1, second: 1 });
        for (const player of ['first', 'second'] as const) {
            expect(only(player, LINEAR_EVENTS)).toEqual(LINEAR_EVENTS);
        }
    });

    test('should play a VPAID ad in each player at the same time', async ({ page }) => {
        const events = LINEAR_EVENTS.map((event) => `vpaid/${event}`);
        await open(page, { first: { roll: 'preRoll', vastTag: VPAID }, second: { roll: 'preRoll', vastTag: VPAID } });
        await playPause(page, 'first');
        await playPause(page, 'second');
        for (const player of ['first', 'second'] as const) {
            await expect.poll(() => only(player, events), { timeout: 15000 }).toHaveLength(events.length);
            await waitForContent(page, player);
            await waitForTime(page, player, 0.5);
            await expect(wrapper(page, player).locator('.fluid_vpaid_slot')).toHaveCount(0);
            expect(only(player, events).sort()).toEqual([...events].sort());
        }
    });
});
