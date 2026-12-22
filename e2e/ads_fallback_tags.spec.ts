import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

const PLAYABLE = '/static/e2e/vast_wrapper_chain_inline.xml';
const NO_AD = '/static/vast_no_ad.xml';
const HTTP_ERROR = '/static/e2e/does_not_exist.xml';
const NOT_XML = '/static/media/logo.png';
const VPAID = '/static/e2e/vpaid_lifecycle.xml';

const AD_MEDIA = '/static/media/ad_5s.mp4';
const CONTENT_MEDIA = '/static/media/content_60s.mp4';

interface Requests {
    /** VAST tags the player requested, in order */
    tags: string[];
    /** Tracking URLs of the playable ad, in order */
    tracked: string[];
}

/**
 * Open the page with the given VAST tag and fallbacks, and start the player.
 * Every tag gets a number, so requests for the same file can be told apart.
 */
async function startPlayer(page: Page, [tag, ...fallbacks]: string[], roll = 'preRoll'): Promise<Requests> {
    const requests: Requests = { tags: [], tracked: [] };

    await page.route('**/e2e-track/**', async (route) => {
        requests.tracked.push(new URL(route.request().url()).pathname.replace('/e2e-track/', ''));
        await route.fulfill({ status: 200, contentType: 'image/gif', body: '' });
    });
    page.on('request', (req) => {
        const { pathname, search } = new URL(req.url());
        if (/^\?tag\d$/.test(search)) {
            requests.tags.push(pathname + search);
        }
    });

    const params = new URLSearchParams({ roll, tag: `${tag}?tag0` });
    fallbacks.forEach((fallback, i) => params.append('fallback', `${fallback}?tag${i + 1}`));

    await page.goto(`/ads_fallback_tags.html?${params}`);
    await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();

    return requests;
}

async function expectPlaying(page: Page, media: string): Promise<void> {
    const video = page.locator('video');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => new URL(v.currentSrc).pathname), { timeout: 15000 }).toBe(media);
    await waitForVideoToPlay(video);
}

const getCallbacks = (page: Page) => page.evaluate(() => (window as any).vastCallbacks);

test.describe('fallback VAST tags (fallbackVastTags)', () => {

    test('should not request a fallback tag when the main tag returns an ad', async ({ page }) => {
        const { tags, tracked } = await startPlayer(page, [PLAYABLE, PLAYABLE]);

        await expectPlaying(page, AD_MEDIA);
        await expect.poll(() => tracked).toContain('inline/complete');
        await expectPlaying(page, CONTENT_MEDIA);

        expect(tags).toEqual([`${PLAYABLE}?tag0`]);
        expect(await getCallbacks(page)).toEqual(['loaded']);
    });

    test('should try the fallback tags in order and stop at the first one with an ad', async ({ page }) => {
        const { tags, tracked } = await startPlayer(page, [NO_AD, HTTP_ERROR, NOT_XML, PLAYABLE, PLAYABLE]);

        await expectPlaying(page, AD_MEDIA);
        await expect.poll(() => tracked).toContain('inline/complete');
        await expectPlaying(page, CONTENT_MEDIA);

        expect(tags).toEqual([`${NO_AD}?tag0`, `${HTTP_ERROR}?tag1`, `${NOT_XML}?tag2`, `${PLAYABLE}?tag3`]);
        // The ad is tracked once, not once per tag that was tried
        expect([...tracked].sort()).toEqual(['inline/complete', 'inline/impression', 'inline/start']);
        expect(await getCallbacks(page)).toEqual(['loaded']);
    });

    test('should use the fallback tag when the main tag returns a VPAID ad and VPAID is not allowed', async ({ page }) => {
        const { tags, tracked } = await startPlayer(page, [VPAID, PLAYABLE]);

        await expectPlaying(page, AD_MEDIA);
        await expect.poll(() => tracked).toContain('inline/impression');

        expect(tags).toEqual([`${VPAID}?tag0`, `${PLAYABLE}?tag1`]);
        await expect(page.locator('.fluid_vpaid_slot')).toHaveCount(0);
    });

    test('should play the content when the main tag and every fallback tag fail', async ({ page }) => {
        const { tags, tracked } = await startPlayer(page, [NO_AD, HTTP_ERROR, NO_AD]);

        await expect.poll(() => getCallbacks(page)).toEqual(['noVast']);
        await expectPlaying(page, CONTENT_MEDIA);

        // The content really progresses, and nothing is retried or tracked in the meantime
        await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(1);
        expect(tags).toEqual([`${NO_AD}?tag0`, `${HTTP_ERROR}?tag1`, `${NO_AD}?tag2`]);
        expect(tracked).toEqual([]);
        expect(await getCallbacks(page)).toEqual(['noVast']);
    });

    test('should use the fallback tag for a midRoll and return to the content afterwards', async ({ page }) => {
        const { tags, tracked } = await startPlayer(page, [NO_AD, PLAYABLE], 'midRoll');

        await expectPlaying(page, CONTENT_MEDIA);
        expect(tracked).toEqual([]);

        await expectPlaying(page, AD_MEDIA);
        await expect.poll(() => tracked).toContain('inline/complete');
        await expectPlaying(page, CONTENT_MEDIA);

        expect(tags).toEqual([`${NO_AD}?tag0`, `${PLAYABLE}?tag1`]);
        // The content continues around the midRoll time (5 s) instead of starting over. The margin is for FP-531: it resumes 1 to 2 s early
        expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(3);
    });
});
