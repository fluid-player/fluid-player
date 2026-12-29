import { createServer, IncomingHttpHeaders, Server } from 'http';
import { AddressInfo } from 'net';
import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

/**
 * How the player requests VAST files: with cookies, so ad servers recognise the viewer, and through the
 * onBeforeXMLHttpRequestOpen / onBeforeXMLHttpRequest hooks, which let a page change the request.
 *
 * The ad server runs in the test on another port. For the browser that is another origin, so the real CORS rules apply.
 */
const AD_MEDIA = 'ad_5s.mp4';
const CONTENT_MEDIA = 'content_60s.mp4';
const COOKIE = 'viewer=e2e';

const OPEN_HOOK = 'onBeforeXMLHttpRequestOpen';
const SEND_HOOK = 'onBeforeXMLHttpRequest';

const inline = `<VAST version="4.0"><Ad id="inline"><InLine>
    <AdSystem>E2E</AdSystem><AdTitle>Ad from another origin</AdTitle>
    <Impression><![CDATA[/e2e-track/impression]]></Impression>
    <Creatives><Creative><Linear>
        <Duration>00:00:00</Duration>
        <MediaFiles><MediaFile delivery="progressive" type="video/mp4" width="640" height="360">/static/media/${AD_MEDIA}</MediaFile></MediaFiles>
    </Linear></Creative></Creatives>
</InLine></Ad></VAST>`;

const wrapper = (vastTag: string) => `<VAST version="4.0"><Ad id="wrapper"><Wrapper>
    <AdSystem>E2E</AdSystem>
    <VASTAdTagURI><![CDATA[${vastTag}]]></VASTAdTagURI>
    <Impression><![CDATA[/e2e-track/wrapper-impression]]></Impression>
</Wrapper></Ad></VAST>`;

const responses: Record<string, (origin: string) => string> = {
    '/inline': () => inline,
    '/no-ad': () => '<VAST version="4.0"></VAST>',
    '/wrapper': (origin) => wrapper(`${origin}/middle`),
    '/middle': (origin) => wrapper(`${origin}/inline`),
    '/wrapper-query': (origin) => wrapper(`${origin}/inline?zone=2&ref=https%3A%2F%2Fexample.com%2F%3Fa%3D1%26b%3D2&kw=a%20b`),
    '/subtitles.vtt': () => 'WEBVTT\n\n00:00:00.000 --> 00:00:59.000\nSubtitle from another origin\n',
    '/thumbnails.vtt': () => 'WEBVTT\n\n00:00.000 --> 01:00.000\n/static/media/timeline/sprite.jpg#xywh=0,0,160,90\n',
    '/suggested.json': () => '[]',
};

type AdServerRequest = { path: string, url: string, headers: IncomingHttpHeaders };

let server: Server;
let origin: string;
let requests: AdServerRequest[];
/** An ad server that allows cookies has to name the origin of the page. With "*" the browser refuses them */
let allowCookies: boolean;

test.beforeEach(async ({ context, page }) => {
    requests = [];
    allowCookies = true;

    server = createServer((request, response) => {
        response.setHeader('Access-Control-Allow-Origin', allowCookies ? request.headers.origin ?? '' : '*');
        if (allowCookies) {
            response.setHeader('Access-Control-Allow-Credentials', 'true');
        }

        // Sent by the browser before a request with a custom header
        if (request.method === 'OPTIONS') {
            response.setHeader('Access-Control-Allow-Headers', 'X-E2E-Token');
            response.writeHead(204).end();
            return;
        }

        const url = request.url ?? '';
        const path = url.split('?')[0];
        requests.push({ path, url, headers: request.headers });

        if (path === '/redirect') {
            response.writeHead(302, { Location: '/inline' }).end();
        } else if (responses[path]) {
            response.setHeader('Content-Type', 'text/xml');
            response.end(responses[path](origin));
        } else {
            response.writeHead(404).end();
        }
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;

    // Cookies are shared between ports, so the ad server gets this one if the player sends cookies
    await context.addCookies([{ name: 'viewer', value: 'e2e', url: origin }]);
    await page.route('**/e2e-track/**', (route) => route.fulfill({ status: 200, contentType: 'image/gif', body: '' }));
});

test.afterEach(() => {
    server.closeAllConnections();
    server.close();
});

const preRoll = (path: string, options = {}) => JSON.stringify([{ roll: 'preRoll', vastTag: origin + path, ...options }]);

async function startPlayer(page: Page, params: Record<string, string>): Promise<void> {
    await page.goto(`/ads_vast_requests.html?${new URLSearchParams(params)}`);
    await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
}

async function expectPlaying(page: Page, media: string): Promise<void> {
    const video = page.locator('video');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentSrc.split('/').pop()), { timeout: 15000 }).toBe(media);
    await waitForVideoToPlay(video);
}

/** Wait until something has really played, and check that it was the content and not an ad */
async function expectOnlyContent(page: Page): Promise<void> {
    const video = page.locator('video');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15000 }).toBeGreaterThan(1);
    expect(await video.evaluate((v: HTMLVideoElement) => v.currentSrc)).toContain(CONTENT_MEDIA);
}

const requestedPaths = () => requests.map(({ path }) => path);
const cookies = () => requests.map(({ headers }) => headers.cookie);
const getHookCalls = (page: Page): Promise<{ name: string, readyState: number, url: string | null }[]> =>
    page.evaluate(() => (window as any).hookCalls);

test.describe('VAST requests', () => {

    test('should send cookies with the VAST and with every wrapper behind it', async ({ page }) => {
        await startPlayer(page, { ads: preRoll('/wrapper') });

        await expectPlaying(page, AD_MEDIA);
        expect(requestedPaths()).toEqual(['/wrapper', '/middle', '/inline']);
        expect(cookies()).toEqual([COOKIE, COOKIE, COOKIE]);
    });

    test('should follow an HTTP redirect of the ad server', async ({ page }) => {
        await startPlayer(page, { ads: preRoll('/redirect') });

        await expectPlaying(page, AD_MEDIA);
        expect(requestedPaths()).toEqual(['/redirect', '/inline']);
        expect(cookies()).toEqual([COOKIE, COOKIE]);
    });

    test('should keep the query string of the VAST tag and of a wrapper as written', async ({ page }) => {
        const query = '?zone=1&ref=https%3A%2F%2Fexample.com%2F%3Fa%3D1%26b%3D2&kw=a%20b';
        await startPlayer(page, { ads: preRoll(`/wrapper-query${query}`) });

        await expectPlaying(page, AD_MEDIA);
        expect(requests.map(({ url }) => url)).toEqual([
            `/wrapper-query${query}`,
            `/inline${query.replace('zone=1', 'zone=2')}`,
        ]);
    });

    test('should play the content when the ad server does not allow cookies', async ({ page }) => {
        allowCookies = false;
        await startPlayer(page, { ads: preRoll('/inline') });

        await expectOnlyContent(page);
        expect(requestedPaths()).toEqual(['/inline']);
    });

    // FP-426: these files used to be requested with cookies, which broke them on servers that don't allow that
    test('should request subtitles, thumbnails and suggested videos without cookies', async ({ page }) => {
        allowCookies = false;
        await startPlayer(page, {
            subtitles: `${origin}/subtitles.vtt`,
            thumbnails: `${origin}/thumbnails.vtt`,
            suggestedVideos: `${origin}/suggested.json`,
        });

        await expect(page.locator('.fluid_subtitles_container')).toHaveText('Subtitle from another origin');
        await expect.poll(() => requestedPaths().sort()).toEqual(['/subtitles.vtt', '/suggested.json', '/thumbnails.vtt']);
        expect(cookies()).toEqual([undefined, undefined, undefined]);
    });
});

test.describe('request hooks', () => {

    test('should call both hooks once for the VAST and for every wrapper, before it is opened and before it is sent', async ({ page }) => {
        await startPlayer(page, { ads: preRoll('/wrapper') });
        await expectPlaying(page, AD_MEDIA);

        // readyState 0: not opened yet. readyState 1: opened, so headers can be set
        expect(await getHookCalls(page)).toEqual(['/wrapper', '/middle', '/inline'].flatMap((path) => [
            { name: OPEN_HOOK, readyState: 0, url: origin + path },
            { name: SEND_HOOK, readyState: 1, url: origin + path },
        ]));
    });

    test('should call the hooks for a fallback VAST tag', async ({ page }) => {
        await startPlayer(page, { ads: preRoll('/no-ad', { fallbackVastTags: [`${origin}/inline`] }) });
        await expectPlaying(page, AD_MEDIA);

        expect((await getHookCalls(page)).map(({ name, url }) => [name, url])).toEqual([
            [OPEN_HOOK, `${origin}/no-ad`], [SEND_HOOK, `${origin}/no-ad`],
            [OPEN_HOOK, `${origin}/inline`], [SEND_HOOK, `${origin}/inline`],
        ]);
    });

    test('should send a header set by the page with the VAST and with every wrapper', async ({ page }) => {
        await startPlayer(page, { ads: preRoll('/wrapper'), header: 'abc' });

        await expectPlaying(page, AD_MEDIA);
        expect(requestedPaths()).toEqual(['/wrapper', '/middle', '/inline']);
        expect(requests.map(({ headers }) => headers['x-e2e-token'])).toEqual(['abc', 'abc', 'abc']);
    });

    // The way around the CORS error of FP-161
    test('should play an ad from a server that does not allow cookies when the page turns them off', async ({ page }) => {
        allowCookies = false;
        await startPlayer(page, { ads: preRoll('/wrapper'), withCredentials: 'false' });

        await expectPlaying(page, AD_MEDIA);
        expect(requestedPaths()).toEqual(['/wrapper', '/middle', '/inline']);
        expect(cookies()).toEqual([undefined, undefined, undefined]);
    });

    test('should call the hooks for subtitles, thumbnails and suggested videos', async ({ page }) => {
        const files = ['/subtitles.vtt', '/suggested.json', '/thumbnails.vtt'].map((path) => origin + path);
        await startPlayer(page, { subtitles: files[0], suggestedVideos: files[1], thumbnails: files[2] });

        for (const hook of [OPEN_HOOK, SEND_HOOK]) {
            await expect.poll(async () => (await getHookCalls(page))
                .filter(({ name }) => name === hook).map(({ url }) => url).sort()
            ).toEqual(files);
        }
    });
});
