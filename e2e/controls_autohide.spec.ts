import { test, expect, Page } from '@playwright/test';
import { waitForVideoToPlay } from './functions/video';

// Same value as autoHideTimeout in controls_autohide.html
const AUTO_HIDE_TIMEOUT = 2000;

const getControlBar = (page: Page) => page.locator('.fluid_controls_container');
const getVideo = (page: Page) => page.locator('video');

/**
 * Open the page and start the video, with the mouse over the middle of the player
 */
async function openAndPlay(page: Page, query: string = ''): Promise<void> {
    await page.goto(`/controls_autohide.html${query}`);
    await page.locator('.fluid_initial_play').click();
    await waitForVideoToPlay(getVideo(page));
    await expect(getControlBar(page)).toBeVisible();
}

/**
 * Move the mouse to a position inside the player, relative to its top left corner
 */
async function moveMouseInPlayer(page: Page, x: number, y: number): Promise<void> {
    const box = (await getVideo(page).boundingBox())!;
    await page.mouse.move(box.x + x, box.y + y);
}

async function moveMouseOutOfPlayer(page: Page): Promise<void> {
    const box = (await getVideo(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height + 100);
}

test.describe('control bar auto-hide', () => {

    test.beforeEach(() => {
        console.log(`Running ${test.info().title}`);
    });

    test('should hide the controls, title and cursor once the mouse is idle, and show them when it moves', async ({ page }) => {
        const title = page.locator('.fp_title');

        await openAndPlay(page);
        await moveMouseInPlayer(page, 200, 100);

        // Still visible halfway through the timeout
        await page.waitForTimeout(AUTO_HIDE_TIMEOUT / 2);
        await expect(getControlBar(page)).toBeVisible();
        await expect(title).toBeVisible();

        await expect(getControlBar(page)).toBeHidden();
        await expect(title).toBeHidden();
        await expect(getVideo(page)).toHaveCSS('cursor', 'none');

        await moveMouseInPlayer(page, 250, 150);
        await expect(getControlBar(page)).toBeVisible();
        await expect(title).toBeVisible();
        await expect(getVideo(page)).toHaveCSS('cursor', 'default');

        // The timer starts again
        await expect(getControlBar(page)).toBeHidden();
    });

    test('should keep the controls visible while the mouse keeps moving', async ({ page }) => {
        await openAndPlay(page);

        const end = Date.now() + AUTO_HIDE_TIMEOUT * 2;
        for (let i = 0; Date.now() < end; i++) {
            await moveMouseInPlayer(page, 200 + (i % 2) * 50, 100);
            await page.waitForTimeout(200);
            await expect(getControlBar(page)).toHaveCSS('visibility', 'visible');
            await expect(getVideo(page)).toHaveCSS('cursor', 'default');
        }

        await expect(getControlBar(page)).toBeHidden();
    });

    test('should keep the controls visible while the volume bar is held', async ({ page }) => {
        await openAndPlay(page);

        // Not the progress bar: holding that pauses the video, and a paused video always shows its controls
        const volumeBar = (await page.locator('.fluid_control_volume_container').boundingBox())!;
        await page.mouse.move(volumeBar.x + volumeBar.width / 2, volumeBar.y + volumeBar.height / 2);
        await page.mouse.down();

        await page.waitForTimeout(AUTO_HIDE_TIMEOUT * 2);
        await expect(getControlBar(page)).toBeVisible();

        await page.mouse.up();
        await expect(getControlBar(page)).toBeHidden();
    });

    test('should hide the controls after the mouse leaves the player, and show them when it comes back', async ({ page }) => {
        await openAndPlay(page);

        await moveMouseOutOfPlayer(page);
        await page.waitForTimeout(AUTO_HIDE_TIMEOUT / 2);
        await expect(getControlBar(page)).toBeVisible();
        await expect(getControlBar(page)).toBeHidden();

        await moveMouseInPlayer(page, 200, 100);
        await expect(getControlBar(page)).toBeVisible();
    });

    test('should hide and show the controls in fullscreen', async ({ page }) => {
        await openAndPlay(page);

        await page.locator('.fluid_control_fullscreen').click();
        await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
        await expect(getControlBar(page)).toBeHidden();

        await moveMouseInPlayer(page, 200, 100);
        await expect(getControlBar(page)).toBeVisible();
        await expect(getControlBar(page)).toBeHidden();
    });

    test('should move the subtitles down when the controls hide and back up when they show', async ({ page }) => {
        const subtitles = page.locator('.fluid_subtitles_container');

        await openAndPlay(page);
        await moveMouseInPlayer(page, 200, 100);
        await expect(subtitles).toHaveCSS('bottom', '46px');

        await expect(getControlBar(page)).toBeHidden();
        await expect(subtitles).toHaveCSS('bottom', '12px');

        await moveMouseInPlayer(page, 250, 150);
        await expect(subtitles).toHaveCSS('bottom', '46px');
    });

    test('should hide and show the controls without a fade when animated is false', async ({ page }) => {
        await openAndPlay(page, '?animated=false');

        await expect(getControlBar(page)).toHaveCSS('display', 'none');
        await expect(getControlBar(page)).not.toHaveClass(/fade_out/);

        await moveMouseInPlayer(page, 200, 100);
        await expect(getControlBar(page)).toHaveCSS('display', 'block');
        await expect(getControlBar(page)).not.toHaveClass(/fade_in/);
    });

    test('should keep the controls visible over an idle mouse when autoHide is false', async ({ page }) => {
        await openAndPlay(page, '?autoHide=false');
        await moveMouseInPlayer(page, 200, 100);

        await page.waitForTimeout(AUTO_HIDE_TIMEOUT * 2);
        await expect(getControlBar(page)).toBeVisible();
        await expect(page.locator('.fp_title')).toBeVisible();
        await expect(getVideo(page)).toHaveCSS('cursor', 'default');
    });
});

// A laptop with a touch screen: the mouse has to count as activity there too (FP-453)
test.describe('control bar auto-hide on a device with mouse and touch', () => {
    test.use({ hasTouch: true });

    test('should hide the controls once the mouse is idle and show them when it moves', async ({ page }) => {
        await openAndPlay(page);
        expect(await page.evaluate(() => 'ontouchstart' in window)).toBe(true);

        await moveMouseInPlayer(page, 200, 100);
        await expect(getControlBar(page)).toBeHidden();
        await expect(getVideo(page)).toHaveCSS('cursor', 'none');

        await moveMouseInPlayer(page, 250, 150);
        await expect(getControlBar(page)).toBeVisible();
        await expect(getVideo(page)).toHaveCSS('cursor', 'default');
    });
});
