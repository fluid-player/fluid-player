import { test, expect, Page } from '@playwright/test';
import { getVideoCurrentTime } from './functions/video';

/**
 * Ad servers write their VAST in many ways: several URLs for one event, more than one creative,
 * URLs with or without CDATA, optional elements left out, ...
 * Each test answers the VAST request with its own document, so the XML is next to what is expected of it.
 *
 * VAST 4.0 spec reference: InLine, Creative, Linear and CompanionAds elements, and "Tracking" (~p.19).
 */
const TRACKER = 'http://www.example.com';
const AD = '/static/media/ad_5s.mp4';
const CONTENT = 'content_60s.mp4';

const MEDIA_FILES = `<MediaFiles><MediaFile delivery="progressive" type="video/mp4" width="640" height="360">${AD}</MediaFile></MediaFiles>`;

const linear = (children: string = MEDIA_FILES) => `<Linear><Duration>00:00:00</Duration>${children}</Linear>`;

const vast = (inLine: string, attributes = 'version="4.0"') => `<?xml version="1.0" encoding="UTF-8"?>
    <VAST ${attributes}><Ad id="1"><InLine><AdSystem>Test</AdSystem><AdTitle>Test</AdTitle>${inLine}</InLine></Ad></VAST>`;

const COMPANION = `<Creative><CompanionAds><Companion width="300" height="250">
    <StaticResource creativeType="image/png">${TRACKER}/companion.png</StaticResource>
    <CompanionClickThrough>${TRACKER}/companion-landing</CompanionClickThrough>
    <CompanionClickTracking>${TRACKER}/companion-click</CompanionClickTracking>
</Companion></CompanionAds></Creative>`;

test.describe('VAST document variations', () => {
    let requests: string[];
    let pageErrors: string[];

    test.beforeEach(async ({ page, context }) => {
        console.log(`Running ${test.info().title}`);
        requests = [];
        pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));

        // Answer the ad tracking and the landing page here, so nothing reaches the network
        await context.route(`${TRACKER}/**`, (route) => {
            requests.push(route.request().url().replace(TRACKER, ''));
            return route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' });
        });
    });

    const start = async (page: Page, document: string, contentType = 'application/xml') => {
        await page.route('**/vast-of-the-test.xml', (route) => route.fulfill({ status: 200, contentType, body: document }));
        await page.goto('/ads_vast_documents.html');
        await page.locator('#fluid_video_wrapper_fluid-player-e2e-case').click();
    };

    /** Wait until the given file is loaded and playing */
    const waitForPlaying = async (page: Page, file: string) => {
        const video = page.locator('video');
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentSrc), { timeout: 15000 }).toContain(file);
        await expect.poll(() => getVideoCurrentTime(video)).toBeGreaterThan(0.3);
    };

    // The player can send the same URL twice (FP-496), and the browser then usually requests it once. So only look at which URLs were requested
    const requested = (prefix: string) => [...new Set(requests)].filter((url) => url.startsWith(prefix)).sort();

    test('should request every URL when an event has more than one', async ({ page, context }) => {
        await start(page, vast(`
            <Impression id="a">${TRACKER}/impression-a</Impression>
            <Impression id="b">${TRACKER}/impression-b</Impression>
            <Creatives><Creative>${linear(`
                <TrackingEvents>
                    <Tracking event="start">${TRACKER}/start-a</Tracking>
                    <Tracking event="complete">${TRACKER}/complete-a</Tracking>
                    <Tracking event="start">${TRACKER}/start-b</Tracking>
                    <Tracking event="complete">${TRACKER}/complete-b</Tracking>
                    <Tracking event="mute">${TRACKER}/mute-a</Tracking>
                    <Tracking event="mute">${TRACKER}/mute-b</Tracking>
                </TrackingEvents>
                <VideoClicks>
                    <ClickThrough>${TRACKER}/landing</ClickThrough>
                    <ClickTracking id="a">${TRACKER}/click-a</ClickTracking>
                    <ClickTracking id="b">${TRACKER}/click-b</ClickTracking>
                </VideoClicks>
                ${MEDIA_FILES}`)}
            </Creative></Creatives>`));

        await waitForPlaying(page, AD);
        await expect.poll(() => requested('/impression')).toEqual(['/impression-a', '/impression-b']);
        await expect.poll(() => requested('/start')).toEqual(['/start-a', '/start-b']);

        await page.locator('.fluid_control_mute').click();
        await expect.poll(() => requested('/mute')).toEqual(['/mute-a', '/mute-b']);

        const landingPage = context.waitForEvent('page');
        await page.locator('.vast_clickthrough_layer').click();
        await (await landingPage).close();
        await expect.poll(() => requested('/click')).toEqual(['/click-a', '/click-b']);
        expect(requested('/complete')).toEqual([]);

        // The click paused the ad
        await page.locator('.vast_clickthrough_layer').click();
        await waitForPlaying(page, CONTENT);
        await expect.poll(() => requested('/complete')).toEqual(['/complete-a', '/complete-b']);
    });

    const LINEAR_CREATIVE = `<Creative>${linear(`
        <TrackingEvents><Tracking event="start">${TRACKER}/start</Tracking></TrackingEvents>
        <VideoClicks><ClickThrough>${TRACKER}/landing</ClickThrough></VideoClicks>
        ${MEDIA_FILES}`)}</Creative>`;

    // The ad used to be dropped when the companion came first (FP-317)
    for (const [order, creatives] of [
        ['before', COMPANION + LINEAR_CREATIVE],
        ['after', LINEAR_CREATIVE + COMPANION],
    ]) {
        test(`should play the linear ad when a companion comes ${order} it`, async ({ page, context }) => {
            await start(page, vast(`<Impression>${TRACKER}/impression</Impression><Creatives>${creatives}</Creatives>`));

            await waitForPlaying(page, AD);
            await expect.poll(() => requested('/')).toEqual(['/impression', '/start']);

            // The click goes to the page of the linear ad, not to the one of the companion
            const landingPage = context.waitForEvent('page');
            await page.locator('.vast_clickthrough_layer').click();
            await expect(await landingPage).toHaveURL(`${TRACKER}/landing`);
            expect(requested('/companion')).toEqual([]);
        });
    }

    const urlNotations: [string, (url: string) => string][] = [
        ['CDATA', (url) => `<![CDATA[${url}]]>`],
        ['CDATA with spaces and line breaks around it', (url) => `\n    <![CDATA[ \n ${url} \n ]]>\n  `],
        ['escaped text', (url) => ` ${url.replace(/&/g, '&amp;')} `],
    ];

    for (const [name, write] of urlNotations) {
        test(`should read URLs written as ${name}`, async ({ page, context }) => {
            const query = '?a=1&b=two%20words&c=%3Chtml%3E&url=https%3A%2F%2Fexample.org%2F%3Fd%3D1%26e%3D2';
            await start(page, vast(`
                <Impression>${write(`${TRACKER}/impression${query}`)}</Impression>
                <Creatives><Creative>${linear(`
                    <TrackingEvents><Tracking event="start">${write(`${TRACKER}/start${query}`)}</Tracking></TrackingEvents>
                    <VideoClicks>
                        <ClickThrough>${write(`${TRACKER}/landing${query}`)}</ClickThrough>
                        <ClickTracking>${write(`${TRACKER}/click${query}`)}</ClickTracking>
                    </VideoClicks>
                    <MediaFiles><MediaFile delivery="progressive" type="video/mp4" width="640" height="360">${write(`${AD}${query}`)}</MediaFile></MediaFiles>
                `)}</Creative></Creatives>`));

            await waitForPlaying(page, `${AD}${query}`);

            const landingPage = context.waitForEvent('page');
            await page.locator('.vast_clickthrough_layer').click();
            await expect(await landingPage).toHaveURL(`${TRACKER}/landing${query}`);
            await expect.poll(() => requested('/')).toEqual(
                ['click', 'impression', 'landing', 'start'].map((path) => `/${path}${query}`)
            );
        });
    }

    test('should play an ad without any of the optional elements, and then the content', async ({ page }) => {
        await start(page, vast(`<Creatives><Creative>${linear()}</Creative></Creatives>`));

        await waitForPlaying(page, AD);
        await expect(page.locator('.skip_button')).toHaveCount(0);
        await waitForPlaying(page, CONTENT);
        expect(requests).toEqual([]);
        expect(pageErrors).toEqual([]);
    });

    test('should ignore empty elements', async ({ page }) => {
        await start(page, vast(`
            <Error/><Impression/><Impression>${TRACKER}/impression</Impression>
            <Creatives><Creative>${linear(`
                <TrackingEvents><Tracking event="start"/><Tracking event="start">${TRACKER}/start</Tracking></TrackingEvents>
                <VideoClicks/>
                ${MEDIA_FILES}`)}
            </Creative></Creatives>
            <Extensions/>`));

        await waitForPlaying(page, AD);
        await expect.poll(() => requested('/')).toEqual(['/impression', '/start']);
        await waitForPlaying(page, CONTENT);
        expect(pageErrors).toEqual([]);
    });

    const versions: [string, string][] = [
        ['VAST 2', 'version="2.0"'],
        ['VAST 3 with a schema location', 'version="3.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="vast.xsd"'],
        ['VAST 4 with a namespace', 'version="4.2" xmlns="http://www.iab.com/VAST"'],
    ];

    for (const [name, attributes] of versions) {
        test(`should play a ${name}, and ignore the elements it doesn't use`, async ({ page }) => {
            await start(page, vast(`
                <Description>Test</Description><Advertiser>Test</Advertiser><Pricing model="cpm" currency="USD">1.00</Pricing>
                <Category authority="iabtechlab.com">IAB1</Category><Survey>${TRACKER}/survey</Survey>
                <AdVerifications><Verification vendor="test">
                    <JavaScriptResource apiFramework="omid">${TRACKER}/verification.js</JavaScriptResource>
                    <TrackingEvents><Tracking event="verificationNotExecuted">${TRACKER}/not-executed</Tracking></TrackingEvents>
                </Verification></AdVerifications>
                <Impression>${TRACKER}/impression</Impression>
                <Creatives><Creative><UniversalAdId idRegistry="test">1</UniversalAdId>${linear()}</Creative></Creatives>
                <Extensions><Extension type="test"><Unknown>${TRACKER}/unknown</Unknown></Extension></Extensions>
            `, attributes));

            await waitForPlaying(page, AD);
            await expect.poll(() => requested('/')).toEqual(['/impression']);
            await waitForPlaying(page, CONTENT);
            expect(requested('/')).toEqual(['/impression']);
            expect(pageErrors).toEqual([]);
        });
    }

    test('should play the video from AdParameters when there are no MediaFiles', async ({ page }) => {
        const adParameters = JSON.stringify({ videos: [{ url: AD, mimetype: 'video/mp4' }] });
        await start(page, vast(`
            <Impression>${TRACKER}/impression</Impression>
            <Creatives><Creative>${linear(`<AdParameters><![CDATA[${adParameters}]]></AdParameters>`)}</Creative></Creatives>`));

        await waitForPlaying(page, AD);
        await expect.poll(() => requested('/')).toEqual(['/impression']);
        await waitForPlaying(page, CONTENT);
    });

    // The player used to request the AdParameters as if they were a URL (FP-402)
    test('should play the MediaFile and not use AdParameters when there are both', async ({ page }) => {
        const urls: string[] = [];
        page.on('request', (request) => urls.push(decodeURIComponent(request.url())));
        const adParameters = JSON.stringify({ videos: [{ url: '/static/media/ad_15s.mp4', mimetype: 'video/mp4' }] });
        await start(page, vast(`<Creatives><Creative>${linear(`
            <AdParameters><![CDATA[${adParameters}]]></AdParameters>${MEDIA_FILES}`)}</Creative></Creatives>`));

        await waitForPlaying(page, AD);
        await waitForPlaying(page, CONTENT);
        expect(urls.filter((url) => url.includes('ad_15s.mp4') || url.includes('mimetype'))).toEqual([]);
    });

    const complete = vast(`<Impression>${TRACKER}/impression</Impression><Creatives>${LINEAR_CREATIVE}</Creatives>`);
    const unusable: [string, string, string][] = [
        ['an empty response', '', 'application/xml'],
        ['a VAST that is cut off', complete.slice(0, -30), 'application/xml'],
        ['an HTML page', '<!doctype html><html><body><p>Not available<br></body></html>', 'text/html'],
        ['JSON', '{"ads":[]}', 'application/json'],
        ['an ad without creatives', vast(`<Impression>${TRACKER}/impression</Impression><Creatives></Creatives>`), 'application/xml'],
        ['an ad with only a companion', vast(`<Impression>${TRACKER}/impression</Impression><Creatives>${COMPANION}</Creatives>`), 'application/xml'],
    ];

    for (const [name, document, contentType] of unusable) {
        test(`should play the content when the ad server returns ${name}`, async ({ page }) => {
            await start(page, document, contentType);

            await waitForPlaying(page, CONTENT);
            expect(requests).toEqual([]);
            expect(pageErrors).toEqual([]);
        });
    }
});
