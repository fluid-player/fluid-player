'use strict';

// Chapters on the progress bar, from a WebVTT file or an inline list (layoutControls.chapters).

const LOAD_TIMEOUT_MS = 5000;
// After a touch, browsers send synthetic mouse events (and never a mouseleave): ignore them for a while
const TOUCH_MOUSE_GUARD_MS = 800;
// Two times closer than this are the same point on the bar
const SAME_TIME_EPSILON = 0.001;
// A chapter ending this close to the duration ends at it: chapter files and media often differ by rounding (60.0 vs 60.008)
const END_TOLERANCE = 0.05;
// Chapters kept at most; later ones are left out. This bounds the work for any file or list (clean-up, gap elements,
// mask stops, the hover and current-chapter lookups). 500 is 2.5 times the busiest case QA plans for (200 chapters);
// beyond it a chapter is under 3 px of a 1280 px bar on average, too narrow to hover reliably
const MAX_CHAPTERS = 500;
// Gaps closer than this to the previous drawn gap, at the bar's current width, are not drawn: 2 px gaps packed tighter
// would leave little of the bar visible. Only the marks thin out; every chapter is still kept, hovered and reported
const MIN_GAP_SPACING_PX = 6;

const isFiniteNumber = (value) => typeof value === 'number' && isFinite(value);

/**
 * The gaps to draw on a bar of the given width: left to right, a gap is kept when it's at least MIN_GAP_SPACING_PX
 * from the previous kept one. The first gap is always kept.
 *
 * @param {number[]} gaps Ascending times
 * @param {number} duration
 * @param {number} width Bar width in px, > 0
 * @returns {number[]}
 */
function thinGaps(gaps, duration, width) {
    const minTime = MIN_GAP_SPACING_PX * duration / width;
    const kept = [];

    gaps.forEach((gap) => {
        // The small tolerance keeps gaps exactly MIN_GAP_SPACING_PX apart despite floating-point rounding
        if (!kept.length || gap - kept[kept.length - 1] >= minTime * (1 - 1e-9)) {
            kept.push(gap);
        }
    });

    return kept;
}

const sameGaps = (a, b) => !!a && !!b && a.length === b.length && a.every((gap, i) => gap === b[i]);

/**
 * Cleans the chapter entries for a video of the given duration.
 *
 * Entries are { startTime, endTime?, title }. The input is never mutated.
 * 1. Drops invalid entries (non-numeric start, empty title, end not after start); a negative start becomes 0.
 * 2. Sorts by start time; equal starts keep their given order (the sort is stable).
 * 3. A missing end runs to the next greater start, or to the end of the video.
 * 4. Drops chapters starting at or after the duration; cuts ends at the duration (an end within END_TOLERANCE of it
 *    counts as the end).
 * 5. An overlapping chapter starts where the previous one ends; one left with no length is dropped.
 * 6. Keeps the first MAX_CHAPTERS chapters; capped tells whether any were left out.
 *
 * @param {Array} entries
 * @param {number} duration
 * @returns {{chapters: Array<{index: number, title: string, startTime: number, endTime: number}>, gaps: number[],
 *     capped: boolean}}
 */
export function normalizeChapters(entries, duration) {
    if (!Array.isArray(entries) || !(duration > 0) || !isFinite(duration)) {
        return { chapters: [], gaps: [], capped: false };
    }

    const valid = [];
    entries.forEach((entry) => {
        if (!entry || typeof entry !== 'object') {
            return;
        }

        const { title } = entry;
        let { startTime, endTime } = entry;

        if (!isFiniteNumber(startTime) || typeof title !== 'string' || title.trim() === '') {
            return;
        }

        startTime = Math.max(0, startTime);

        if (endTime === undefined || endTime === null) {
            endTime = undefined;
        } else if (!isFiniteNumber(endTime) || endTime <= startTime) {
            return;
        }

        valid.push({ startTime, endTime, title });
    });

    // Array.prototype.sort is stable in every supported engine
    valid.sort((a, b) => a.startTime - b.startTime);

    // A missing end runs to the next greater start: one backward pass, since equal starts sit next to each other
    let nextGreaterStart = duration;
    for (let i = valid.length - 1; i >= 0; i--) {
        const chapter = valid[i];
        const next = valid[i + 1];

        if (next && next.startTime > chapter.startTime) {
            nextGreaterStart = next.startTime;
        }

        if (chapter.endTime === undefined) {
            chapter.endTime = nextGreaterStart;
        }
    }

    const chapters = [];
    let cursor = 0;

    let capped = false;

    for (let i = 0; i < valid.length; i++) {
        const chapter = valid[i];

        if (chapter.startTime >= duration) {
            break;
        }

        const startTime = Math.max(chapter.startTime, cursor);
        let endTime = Math.min(chapter.endTime, duration);
        if (duration - endTime < END_TOLERANCE) {
            endTime = duration;
        }

        if (startTime >= endTime) {
            continue;
        }

        if (chapters.length === MAX_CHAPTERS) {
            capped = true;
            break;
        }

        chapters.push({ index: chapters.length, title: chapter.title, startTime, endTime });
        cursor = endTime;
    }

    const gaps = [];
    const addGap = (time) => {
        if (time <= 0 || time >= duration) {
            return;
        }

        // Chapters are in order and don't overlap, so gaps come in ascending order: only the last one can be the same
        if (!gaps.length || time - gaps[gaps.length - 1] >= SAME_TIME_EPSILON) {
            gaps.push(time);
        }
    };

    chapters.forEach((chapter, i) => {
        addGap(chapter.startTime);

        const next = chapters[i + 1];
        if (!next || Math.abs(next.startTime - chapter.endTime) >= SAME_TIME_EPSILON) {
            addGap(chapter.endTime);
        }
    });

    return { chapters, gaps, capped };
}

/**
 * Plain text of a parsed WebVTT cue: tags removed, entities decoded, lines joined with a space.
 */
const cueTitle = (cue) => {
    const collect = (node) => {
        if (!node || !Array.isArray(node.children)) {
            return '';
        }

        return node.children.map((child) => {
            if (child.type === 'text') {
                return child.value;
            }

            return child.type === 'object' ? collect(child) : '';
        }).join('');
    };

    return collect(cue.tree).replace(/\s+/g, ' ').trim();
};

const WEBVTT_SIGNATURE = /^\uFEFF?WEBVTT(?:[ \t][^\r\n]*)?(?:\r\n|\r|\n|$)/;

const copyChapter = chapter => chapter ? {
    index: chapter.index,
    title: chapter.title,
    startTime: chapter.startTime,
    endTime: chapter.endTime
} : null;

export default function (playerInstance) {
    playerInstance.normalizeChapters = normalizeChapters;

    // off: not configured | loading: file requested | waiting: data ready, duration unknown
    // shown / hidden (linear ad) | failed | disabled (VR, live) | cleared (suggested video)
    const state = {
        status: 'off',
        source: null,
        entries: null,
        chapters: [],
        gaps: [],
        // The gaps drawn (elements and mask), and the bar width they were thinned for
        drawnGaps: null,
        drawnWidth: null,
        // Whether the thinning was logged for the elements drawn: once, not on every redraw while a window is resized
        thinningLogged: false,
        resizeObserver: null,
        duration: 0,
        loadToken: 0,
        lastFiredIndex: null,
        // Last content time checked for a chapter change, and the time to get back to after an ad before the next check
        lastContentTime: 0,
        resumeTime: null,
        contentStarted: false,
        lastTouchTime: 0,
        showWhenContentReady: false,
        elements: null,
        listeners: []
    };

    playerInstance.chaptersState = state;

    const debug = (...msg) => playerInstance.debugMessage('[chapters]', ...msg);

    const listen = (target, type, handler, listenerOptions) => {
        target.addEventListener(type, handler, listenerOptions);
        state.listeners.push(() => target.removeEventListener(type, handler, listenerOptions));
    };

    const getConfig = () => {
        const option = playerInstance.displayOptions.layoutControls.chapters;

        if (option === null || typeof option === 'undefined') {
            return null;
        }

        if (typeof option !== 'object' || Array.isArray(option)) {
            debug('layoutControls.chapters ignored: expected { file } or { list }');
            return null;
        }

        const hasFile = typeof option.file === 'string' && option.file.trim() !== '';
        const hasList = Array.isArray(option.list);

        if (hasFile && hasList) {
            debug('both chapters.file and chapters.list are set, chapters.file is used');
        }

        if (hasFile) {
            return { source: 'file', file: option.file };
        }

        if (hasList) {
            return { source: 'list', list: option.list };
        }

        debug('layoutControls.chapters ignored: expected a non-empty file URL or a list array');
        return null;
    };

    const isLiveContent = () => {
        if (playerInstance.isLiveStream === true || playerInstance.mainVideoDuration === Infinity) {
            return true;
        }

        const hls = playerInstance.hlsPlayer;
        if (hls && hls.levels && hls.levels[hls.currentLevel] && hls.levels[hls.currentLevel].details &&
            hls.levels[hls.currentLevel].details.live) {
            return true;
        }

        const dash = playerInstance.dashPlayer;
        if (dash && typeof dash.isDynamic === 'function') {
            try {
                return !!dash.isDynamic();
            } catch (_ignored) {
                return false;
            }
        }

        return false;
    };

    const fail = (...reason) => {
        state.status = 'failed';
        debug('no chapters drawn:', ...reason);
    };

    const loadParser = () => {
        if (window.WebVTTParser) {
            return Promise.resolve(window.WebVTTParser);
        }

        return import(/* webpackChunkName: "webvtt" */ '../../vendor/webvtt').then((it) => {
            window.WebVTTParser = it.default;
            return it.default;
        });
    };

    const parseFile = (Parser, text) => {
        if (typeof text !== 'string' || !WEBVTT_SIGNATURE.test(text)) {
            return null;
        }

        const parsed = new Parser().parse(text);

        return (parsed.cues || []).map(cue => ({
            startTime: cue.startTime,
            endTime: cue.endTime,
            title: cueTitle(cue)
        }));
    };

    const loadFile = (url) => {
        const token = ++state.loadToken;
        state.status = 'loading';

        // The request has the same timeout, but not every engine fires it (WebKit can deliver a late reply):
        // after 5 s without an answer the load counts as failed and a late reply is ignored. Only the file is timed,
        // not the parser chunk loaded alongside it
        const timeoutId = setTimeout(() => {
            if (token === state.loadToken && state.status === 'loading') {
                state.loadToken++;
                fail(`no answer for the chapters file ${url} within ${LOAD_TIMEOUT_MS / 1000} s`);
            }
        }, LOAD_TIMEOUT_MS);
        state.listeners.push(() => clearTimeout(timeoutId));

        const request = playerInstance.sendRequestAsync(url, false, LOAD_TIMEOUT_MS).then((response) => {
            clearTimeout(timeoutId);
            return response;
        });

        Promise.all([loadParser(), request])
            .then(([Parser, response]) => {
                if (token !== state.loadToken || state.status !== 'loading') {
                    return;
                }

                const entries = parseFile(Parser, response.responseText);

                if (entries === null) {
                    fail('the chapters file has no WEBVTT signature', url);
                    return;
                }

                onDataReady(entries);
            })
            .catch((error) => {
                clearTimeout(timeoutId);

                if (token !== state.loadToken || state.status !== 'loading') {
                    return;
                }

                const status = error && typeof error.status !== 'undefined' ? ` (HTTP status ${error.status})` : '';
                fail(`could not load the chapters file ${url}${status}`, error instanceof Error ? error : '');
            });
    };

    const onDataReady = (entries) => {
        state.entries = entries;
        state.status = 'waiting';

        if (playerInstance.mainVideoDuration > 0) {
            draw();
        }
        // Otherwise mainVideoDurationSet calls draw()
    };

    const buildMask = () => {
        const stops = [];
        let previous = '0px';
        // The cut is as wide as the gap elements, so a width set by the publisher's CSS also widens a transparent gap
        const gapElement = state.elements.holder.firstChild;
        const half = (gapElement && parseFloat(getComputedStyle(gapElement).width) || 0) / 2 + 'px';

        (state.drawnGaps || []).forEach((gap) => {
            const percent = (gap / state.duration * 100).toFixed(4) + '%';
            stops.push(`#000 ${previous} calc(${percent} - ${half})`);
            stops.push(`transparent calc(${percent} - ${half}) calc(${percent} + ${half})`);
            previous = `calc(${percent} + ${half})`;
        });

        stops.push(`#000 ${previous} 100%`);

        return `linear-gradient(to right, ${stops.join(', ')})`;
    };

    /**
     * Draws the gaps thinned for the bar's current width (gap elements and mask together). Does nothing when the
     * width hasn't changed. While the bar has no width (hidden), the gaps already drawn stay; on the first draw every
     * gap is drawn, and they thin out as soon as the bar has a width.
     */
    const layoutGaps = () => {
        if (!state.elements) {
            return;
        }

        const { progressContainer } = playerInstance.domRef.controls;
        const width = progressContainer.getBoundingClientRect().width;

        if (width === state.drawnWidth || (!(width > 0) && state.drawnGaps)) {
            return;
        }

        state.drawnWidth = width;
        const drawn = width > 0 ? thinGaps(state.gaps, state.duration, width) : state.gaps.slice();

        if (sameGaps(drawn, state.drawnGaps)) {
            return;
        }

        state.drawnGaps = drawn;

        const holder = state.elements.holder;
        while (holder.firstChild) {
            holder.removeChild(holder.firstChild);
        }

        drawn.forEach((gap) => {
            const gapElement = document.createElement('div');
            gapElement.className = 'fluid_chapter_gap';
            gapElement.style.left = (gap / state.duration * 100).toFixed(4) + '%';
            holder.appendChild(gapElement);
        });

        if (state.status === 'shown') {
            progressContainer.style.setProperty('--fluid-chapters-mask', buildMask());
        }

        if (drawn.length < state.gaps.length && !state.thinningLogged) {
            state.thinningLogged = true;
            debug(`${drawn.length} of ${state.gaps.length} chapter gaps drawn: the others are under ` +
                `${MIN_GAP_SPACING_PX} px from the previous one on a ${Math.round(width)} px bar ` +
                '(redraws at other widths are not logged)');
        }
    };

    const buildElements = () => {
        const { progressContainer, adMarkers } = playerInstance.domRef.controls;

        const holder = document.createElement('div');
        holder.className = 'fluid_chapters';
        holder.setAttribute('aria-hidden', 'true');

        // Under the ad markers, so ad markers paint over chapter gaps
        progressContainer.insertBefore(holder, adMarkers && adMarkers.parentNode === progressContainer ? adMarkers : null);

        const title = document.createElement('div');
        title.className = 'fluid_chapter_title';
        title.setAttribute('aria-hidden', 'true');
        title.style.display = 'none';
        progressContainer.appendChild(title);

        state.elements = { holder, title };
        state.drawnGaps = null;
        state.drawnWidth = null;
        state.thinningLogged = false;
        layoutGaps();

        // Redrawn when the bar's width changes (window resize, fullscreen, theater, mini player, rotation). Without
        // ResizeObserver, window resize, fullscreen, theater and mini player changes are listened to (initChapters),
        // and the width is checked again when the chapters are shown or hovered
        if (typeof window.ResizeObserver === 'function') {
            state.resizeObserver = new window.ResizeObserver(() => layoutGaps());
            state.resizeObserver.observe(progressContainer);
        }
    };

    const stopResizeObserver = () => {
        if (state.resizeObserver) {
            state.resizeObserver.disconnect();
            state.resizeObserver = null;
        }
    };

    const removeElements = () => {
        const { progressContainer } = playerInstance.domRef.controls;

        progressContainer.classList.remove('fluid_chapters_on');
        progressContainer.style.removeProperty('--fluid-chapters-mask');
        ['played', 'track'].forEach((name) => {
            progressContainer.style.removeProperty(`--fluid-chapters-${name}`);
            progressContainer.style.removeProperty(`--fluid-chapters-${name}-image`);
        });
        stopResizeObserver();
        state.drawnGaps = null;
        state.drawnWidth = null;

        if (state.elements) {
            [state.elements.holder, state.elements.title].forEach((element) => {
                if (element.parentNode) {
                    element.parentNode.removeChild(element);
                }
            });
            state.elements = null;
        }
    };

    const draw = () => {
        if (state.status !== 'waiting') {
            return;
        }

        const duration = playerInstance.mainVideoDuration;

        if (duration === Infinity || (!playerInstance.isCurrentlyPlayingAd && isLiveContent())) {
            disableForLive();
            return;
        }

        if (!(duration > 0) || !isFinite(duration)) {
            return;
        }

        const { chapters, gaps, capped } = normalizeChapters(state.entries, duration);

        if (!chapters.length) {
            fail(`no valid chapters in the ${state.source}`);
            return;
        }

        state.chapters = chapters;
        state.gaps = gaps;
        state.duration = duration;
        buildElements();
        debug(`${chapters.length} chapters drawn from the ${state.source}`);

        if (capped) {
            debug(`more than ${MAX_CHAPTERS} chapters in the ${state.source}: only the first ${MAX_CHAPTERS} are drawn`);
        }

        state.status = 'hidden';

        if (playerInstance.isCurrentlyPlayingAd) {
            // Built during a linear ad: stays hidden until the content resumes
            playerInstance.hideChapters();
        } else if (state.showWhenContentReady) {
            // Built just after an ad break while the content is still reloading: hidden until it's ready
            playerInstance.hideChapters();
            playerInstance.showChaptersWhenContentReady();
        } else {
            playerInstance.showChapters();
        }
    };

    const hideTitle = () => {
        if (state.elements) {
            state.elements.title.style.display = 'none';
        }
    };

    const findChapter = (time) => {
        if (!isFiniteNumber(time)) {
            return null;
        }

        // The last chapter also covers the very end of the video (currentTime === duration once ended)
        return state.chapters.find(chapter => time >= chapter.startTime &&
            (time < chapter.endTime || chapter.endTime >= state.duration)) || null;
    };

    const evaluateCurrentChapter = () => {
        const player = playerInstance.domRef.player;

        if (state.status !== 'shown' || !state.contentStarted || playerInstance.isCurrentlyPlayingAd ||
            player.readyState < 1) {
            return;
        }

        // The content resumes slightly before the ad break: replaying those moments is not a chapter change. Any earlier
        // time is the viewer's own seek, also one made while the content was reloading and the chapters were hidden
        if (state.resumeTime !== null && player.currentTime < state.resumeTime &&
            player.currentTime >= Math.floor(player.mainVideoCurrentTime || 0)) {
            return;
        }

        state.resumeTime = null;
        state.lastContentTime = player.currentTime;

        const chapter = findChapter(player.currentTime);
        const index = chapter ? chapter.index : null;

        if (index === state.lastFiredIndex) {
            return;
        }

        state.lastFiredIndex = index;
        player.dispatchEvent(new CustomEvent('chapterChange', { detail: { chapter: copyChapter(chapter) } }));
    };

    /**
     * Shows the drawn chapters (after a linear ad, or when first drawn). Safe to call at any time.
     *
     * The track's and played bar's backgrounds are captured here from their computed styles (they may come from the
     * publisher's CSS), because with chapters on they're painted by pseudo-elements. Code that changes the played bar's
     * inline colour while chapters are shown must call this again (on master only ad code does, and chapters are
     * hidden then).
     */
    playerInstance.showChapters = () => {
        if (state.status !== 'hidden' && state.status !== 'shown') {
            return;
        }

        if (!playerInstance.isCurrentlyPlayingAd && isLiveContent()) {
            disableForLive();
            return;
        }

        const { progressContainer, progressCurrent } = playerInstance.domRef.controls;
        const progressTrack = progressCurrent.parentNode;

        layoutGaps();
        progressContainer.classList.remove('fluid_chapters_on');
        [['played', progressCurrent], ['track', progressTrack]].forEach(([name, element]) => {
            const { backgroundColor, backgroundImage } = getComputedStyle(element);
            progressContainer.style.setProperty(`--fluid-chapters-${name}`, backgroundColor);
            progressContainer.style.setProperty(`--fluid-chapters-${name}-image`, backgroundImage);
        });
        // Before buildMask(): a hidden gap has no used width
        state.elements.holder.style.display = '';
        progressContainer.style.setProperty('--fluid-chapters-mask', buildMask());
        progressContainer.classList.add('fluid_chapters_on');

        state.status = 'shown';
        evaluateCurrentChapter();
    };

    const isContentReady = () => {
        const player = playerInstance.domRef.player;

        // HAVE_CURRENT_DATA: a frame of the content at the resume time is there, so the bar and time are the content's
        return !playerInstance.isCurrentlyPlayingAd && player.readyState >= 2 && !player.seeking;
    };

    /**
     * Shows the chapters when the content is back after an ad break (switchToMainVideo). The content source is
     * reloaded there and resumes with a seek; until that's done the bar and time still show the ad's, so the chapters
     * wait for the first content timeupdate, seeked or canplay with data at the resume time. If the chapters are
     * still loading, draw() goes through here when they arrive.
     */
    playerInstance.showChaptersWhenContentReady = () => {
        if (state.status === 'loading' || state.status === 'waiting') {
            state.showWhenContentReady = !isContentReady();
            return;
        }

        if (state.status !== 'hidden' && state.status !== 'shown') {
            return;
        }

        if (isContentReady()) {
            state.showWhenContentReady = false;
            playerInstance.showChapters();
            return;
        }

        state.showWhenContentReady = true;
    };

    const onContentMaybeReady = () => {
        if (state.showWhenContentReady && isContentReady()) {
            state.showWhenContentReady = false;
            playerInstance.showChapters();
        }
    };

    /**
     * Hides the chapters while a linear ad plays, and from the start of a pre-roll break (while its VAST request
     * is pending). switchToMainVideo shows them again, also when the pre-roll fails or returns no ad.
     */
    playerInstance.hideChapters = () => {
        state.showWhenContentReady = false;

        if (state.status === 'shown') {
            state.status = 'hidden';
            state.resumeTime = state.lastContentTime;
        }

        if (!state.elements) {
            return;
        }

        playerInstance.domRef.controls.progressContainer.classList.remove('fluid_chapters_on');
        state.elements.holder.style.display = 'none';
        hideTitle();
    };

    /**
     * Removes the chapters for good when another video is loaded in the player (suggested videos).
     */
    playerInstance.clearChapters = () => {
        if (state.status === 'off' || state.status === 'cleared') {
            return;
        }

        state.loadToken++;
        state.status = 'cleared';
        state.chapters = [];
        state.gaps = [];
        removeElements();
        debug('chapters cleared: a new video was loaded');

        if (state.lastFiredIndex !== null) {
            state.lastFiredIndex = null;
            playerInstance.domRef.player.dispatchEvent(new CustomEvent('chapterChange', { detail: { chapter: null } }));
        }
    };

    const disableForLive = () => {
        if (state.status === 'off' || state.status === 'disabled' || state.status === 'cleared') {
            return;
        }

        state.loadToken++;
        state.status = 'disabled';
        state.chapters = [];
        state.gaps = [];
        removeElements();
        debug('no chapters on live streams');
    };

    /**
     * Called by the streaming module when the content turns out to be a live stream.
     */
    playerInstance.disableChaptersForLive = () => {
        if (playerInstance.isCurrentlyPlayingAd) {
            return;
        }

        disableForLive();
    };

    playerInstance.getChapters = () => {
        if (state.status !== 'shown' && state.status !== 'hidden') {
            return [];
        }

        return state.chapters.map(copyChapter);
    };

    playerInstance.getCurrentChapter = () => {
        if (state.status !== 'shown' || playerInstance.isCurrentlyPlayingAd) {
            return null;
        }

        return copyChapter(findChapter(playerInstance.domRef.player.currentTime));
    };

    /**
     * Places the title from the thumbnail's or the hover time's position on the same mousemove, and may move the hover
     * time. Works because their listeners (setupThumbnailPreview, createTimePositionPreview) are added before ours:
     * initChapters() must stay after them in fluidplayer.js.
     */
    const showTitleAt = (event, isTouch) => {
        const { progressContainer } = playerInstance.domRef.controls;

        if (state.status !== 'shown' || playerInstance.isCurrentlyPlayingAd || !state.elements) {
            hideTitle();
            return;
        }

        const totalWidth = progressContainer.clientWidth;
        if (!totalWidth) {
            hideTitle();
            return;
        }

        layoutGaps();

        const offsetX = playerInstance.getEventOffsetX(event, progressContainer);
        const chapter = findChapter(state.duration * offsetX / totalWidth);

        if (!chapter) {
            hideTitle();
            return;
        }

        const title = state.elements.title;
        title.textContent = chapter.title;
        title.style.display = 'block';

        const thumbnail = progressContainer.querySelector('.fluid_timeline_preview_container');
        const timeTooltip = progressContainer.querySelector('.fluid_timeline_preview');

        if (thumbnail && thumbnail.style.display !== 'none' && thumbnail.offsetWidth) {
            // Over the thumbnail's bottom edge, inside its width
            title.classList.add('fluid_chapter_title_on_thumbnail');
            title.style.width = thumbnail.clientWidth + 'px';
            title.style.left = (thumbnail.offsetLeft + thumbnail.clientLeft) + 'px';
            title.style.top = (thumbnail.offsetTop + thumbnail.clientTop + thumbnail.clientHeight - title.offsetHeight) + 'px';
            return;
        }

        title.classList.remove('fluid_chapter_title_on_thumbnail');
        title.style.width = '';

        const titleWidth = title.offsetWidth;
        const keepInsideBar = left => Math.max(0, Math.min(left, totalWidth - titleWidth));

        if (isTouch && timeTooltip) {
            // The hover time has no touch handling: one shown now is left over from a tap's synthetic mousemove, at
            // another position. Hide it so the title under the finger isn't read as that time
            timeTooltip.style.display = 'none';
        }

        if (!isTouch && timeTooltip && timeTooltip.style.display !== 'none' && timeTooltip.offsetHeight) {
            // Just above the hover time, on the same left edge, so both read as one tooltip. The hover time is
            // already kept inside the bar; a wider title moves both left so neither runs past the bar's end
            const widest = Math.max(titleWidth, timeTooltip.offsetWidth);
            const left = Math.max(0, Math.min(timeTooltip.offsetLeft, totalWidth - widest));
            title.style.left = left + 'px';
            timeTooltip.style.left = left + 'px';
            title.style.top = (timeTooltip.offsetTop - title.offsetHeight - 2) + 'px';
        } else {
            // Touch, or no hover time: centred on the finger
            title.style.left = keepInsideBar(offsetX - titleWidth / 2) + 'px';
            title.style.top = (-title.offsetHeight - 8) + 'px';
        }
    };

    const onMouseMove = (event) => {
        if (Date.now() - state.lastTouchTime < TOUCH_MOUSE_GUARD_MS) {
            return;
        }

        showTitleAt(event, false);
    };

    const onMouseLeave = () => {
        if (Date.now() - state.lastTouchTime < TOUCH_MOUSE_GUARD_MS) {
            return;
        }

        hideTitle();
    };

    const onTouchMove = (event) => {
        state.lastTouchTime = Date.now();
        showTitleAt(event, true);
    };

    const onTouchEnd = () => {
        state.lastTouchTime = Date.now();
        hideTitle();
    };

    const onContentStart = () => {
        if (playerInstance.isCurrentlyPlayingAd || playerInstance.domRef.player.readyState < 1) {
            return;
        }

        state.contentStarted = true;
        evaluateCurrentChapter();
    };

    playerInstance.initChapters = () => {
        const config = getConfig();

        if (!config) {
            return;
        }

        if (playerInstance.displayOptions.layoutControls.showCardBoardView) {
            state.status = 'disabled';
            debug('no chapters in VR mode (showCardBoardView)');
            return;
        }

        state.source = config.source;

        const player = playerInstance.domRef.player;
        const { progressContainer } = playerInstance.domRef.controls;

        listen(player, 'mainVideoDurationSet', draw);
        listen(player, 'timeupdate', onContentMaybeReady);
        listen(player, 'seeked', onContentMaybeReady);
        listen(player, 'canplay', onContentMaybeReady);
        listen(player, 'playing', onContentStart);
        listen(player, 'seeking', () => {
            // The player's own seek after an ad ends before the chapters are shown: this one is the viewer's
            if (state.status === 'shown') {
                state.resumeTime = null;
            }
        });
        listen(player, 'seeked', onContentStart);
        listen(player, 'timeupdate', evaluateCurrentChapter);

        listen(progressContainer, 'mousemove', onMouseMove);
        listen(progressContainer, 'mouseleave', onMouseLeave);
        listen(progressContainer, 'touchstart', onTouchMove, { passive: true });
        listen(progressContainer, 'touchmove', onTouchMove, { passive: true });
        listen(progressContainer, 'touchend', onTouchEnd, { passive: true });
        listen(progressContainer, 'touchcancel', onTouchEnd, { passive: true });

        if (typeof window.ResizeObserver !== 'function') {
            listen(window, 'resize', layoutGaps);
            listen(document, 'fullscreenchange', layoutGaps);
            listen(document, 'webkitfullscreenchange', layoutGaps);
            // Theater mode and the mini player resize this player's bar without a window event
            listen(player, 'theatreModeOn', layoutGaps);
            listen(player, 'theatreModeOff', layoutGaps);
            listen(player, 'miniPlayerToggle', layoutGaps);
        }

        playerInstance.destructors.push(() => {
            stopResizeObserver();
            state.loadToken++;
            state.listeners.forEach(remove => remove());
            state.listeners = [];
        });

        if (config.source === 'file') {
            loadFile(config.file);
            return;
        }

        // Copy the entries: the publisher's list is never changed
        onDataReady(config.list.map(entry => (entry && typeof entry === 'object') ? {
            startTime: entry.startTime,
            endTime: entry.endTime,
            title: entry.title
        } : null));
    };
}
