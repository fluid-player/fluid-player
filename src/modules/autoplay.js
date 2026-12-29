/**
 * Auto Play Next Video (FP-323).
 *
 * When the publisher enables `layoutControls.autoPlayNextVideo` and `suggestedVideos.configUrl` is set, a toggle is
 * shown on the control bar. While it is on, the end of a video — after any post-roll ads — starts a countdown overlay
 * for the next suggested video; when the countdown finishes (or the viewer taps Play now) the next video plays.
 *
 * The transition reuses the FP-271 suggested-videos pipeline (clickSuggestedVideo -> resetPlayer), so the chained
 * `configUrl` refresh of the suggested pool happens exactly as it does for a manual click. The next video's metadata
 * comes from the parsed suggested-videos list retained by suggestedVideos.js.
 */
export default function (playerInstance) {
    const DEFAULT_COUNTDOWN = 5;
    const MIN_COUNTDOWN = 3;
    const LONG_COUNTDOWN_NOTICE = 30; // informational only — never clamped
    const LOAD_TIMEOUT_MS = 15000; // safety net for a next-video load that stalls without firing 'error'
    const CHECK_WAIT_MS = 2000; // how long a transition waits for the pre-check of a candidate before switching anyway
    const STREAMING_MIME = /mpegurl|dash\+xml/i; // HLS and DASH: played through the player's streamers
    const STREAMING_URL = /\.(m3u8|mpd)(\?|#|$)/i;
    const PLACEHOLDER_TITLE = 'Next video';
    const BUTTON_OFF_CLASS = 'fluid_autoplay_off';
    const OPEN_CLASS = 'fluid_autoplay_overlay_open';
    const ACTIVATION_KEYS = ['Enter', ' ', 'Spacebar'];

    let countdownTimer = null; // setInterval id while counting down
    let remainingSeconds = 0;
    let overlay = null;
    let liveRegion = null;
    let nextVideo = null; // the item being counted down to
    let isTransitioning = false; // guards the Cancel/Play now/complete races (Scenario 11.3/11.4)
    let onVisibilityChange = null;
    let toggleButton = null;
    let toggleFocusedByPointer = false; // how the toggle got focus: pointer (click) or keyboard (Tab)
    let pointerOverPlayer = false;
    let retryPending = false; // a re-request of the suggested list is in flight (Scenario 11.7)
    let transitionId = 0; // bumped when a transition is abandoned, so its late callbacks are ignored
    let candidateCheck = null; // { url, startedAt, promise, resolve } for the candidate being pre-checked

    const autoPlayOptions = () => playerInstance.displayOptions.layoutControls.autoPlayNextVideo || {};
    const isConfigured = () => !!playerInstance.displayOptions.suggestedVideos.configUrl;
    const isCountingDown = () => countdownTimer !== null;
    const isActivationKey = (event) => ACTIVATION_KEYS.includes(event.key);

    const createElement = (tag, className, text) => {
        const element = document.createElement(tag);
        if (className) {
            element.className = className;
        }
        if (typeof text !== 'undefined') {
            element.textContent = text;
        }
        if (tag === 'button') {
            element.type = 'button';
        }
        return element;
    };

    const emit = (name, detail) => {
        playerInstance.domRef.player.dispatchEvent(new CustomEvent(name, { detail }));
    };

    // --- Configuration validation (FP-444 / Scenario 2.3-2.4) ---
    playerInstance.getAutoPlayCountdown = () => {
        const options = autoPlayOptions();
        const hasKey = Object.prototype.hasOwnProperty.call(options, 'countdown');
        const raw = options.countdown;

        // Not configured at all — use the default silently.
        if (!hasKey || raw === undefined) {
            return DEFAULT_COUNTDOWN;
        }

        // Explicitly set to null is almost always a publisher mistake worth surfacing.
        if (raw === null) {
            console.warn(`[FP_WARNING] autoPlayNextVideo.countdown is null; falling back to default ${DEFAULT_COUNTDOWN}.`);
            return DEFAULT_COUNTDOWN;
        }

        const value = Number(raw);

        if (typeof raw === 'boolean' || !Number.isFinite(value)) {
            console.warn(`[FP_WARNING] autoPlayNextVideo.countdown is not a valid number; falling back to default ${DEFAULT_COUNTDOWN}.`);
            return DEFAULT_COUNTDOWN;
        }

        // The minimum applies to the configured value itself, before any rounding (Scenario 2.4): 2.6 is below 3.
        if (value < MIN_COUNTDOWN) {
            console.warn(`[FP_WARNING] autoPlayNextVideo.countdown value ${value} is below the minimum of ${MIN_COUNTDOWN}; falling back to default ${DEFAULT_COUNTDOWN}.`);
            return DEFAULT_COUNTDOWN;
        }

        // Values of 3 or above are used as configured, fractions included (Scenario 2.4). The overlay shows whole
        // seconds, rounded up.
        if (value > LONG_COUNTDOWN_NOTICE) {
            console.info(`[FluidPlayer] autoPlayNextVideo.countdown value ${value} is unusually long (>${LONG_COUNTDOWN_NOTICE}s); using it as configured.`);
        }

        return value;
    };

    // --- Feature availability (Scenario 1) ---
    // The toggle exists only when the feature is enabled AND a suggestedVideos.configUrl is present.
    playerInstance.isAutoPlayAvailable = () => !!autoPlayOptions().enabled && isConfigured();

    // True while the countdown overlay is on screen.
    playerInstance.isAutoPlayOverlayOpen = () => overlay !== null;

    // Asked by the player's global keyboard handler (captureKey in fluidplayer.js) before it runs a shortcut. Returns
    // true for the keys the autoplay UI handles itself, so captureKey lets them through:
    // - overlay open: Escape and Tab when they are meant for this player (see keyIsForThisPlayer); Enter/Space only
    //   when focus is on an overlay button.
    // - overlay closed: Enter/Space only when the toggle was reached with the keyboard (Scenario 9.2). After a mouse
    //   click the toggle behaves like any other control-bar button: Space pauses, m/f/arrows keep working.
    playerInstance.autoPlayOwnsKey = (event) => {
        if (overlay) {
            if (event.key === 'Escape' || event.key === 'Tab') {
                return keyIsForThisPlayer();
            }
            return isActivationKey(event) && overlay.contains(document.activeElement);
        }
        return isActivationKey(event) && toggleHasKeyboardFocus();
    };

    // Escape and Tab act on this player's overlay only when focus is inside the player, or when nothing has focus
    // (focus on <body>) and the pointer is over the player. Keys typed in the rest of the page, or meant for another
    // player on it, are left alone.
    function keyIsForThisPlayer() {
        const active = document.activeElement;
        if (active && active !== document.body && active !== document.documentElement) {
            return playerInstance.domRef.wrapper.contains(active);
        }
        return pointerOverPlayer;
    }

    function toggleHasKeyboardFocus() {
        return !!toggleButton && document.activeElement === toggleButton && !toggleFocusedByPointer;
    }

    // The first item of the retained suggested-videos list, or null when the queue is empty / not yet loaded.
    playerInstance.getNextSuggestedVideo = () => {
        const list = playerInstance.suggestedVideosList;
        return Array.isArray(list) && list.length ? (list[0] || null) : null;
    };

    // Should the end of the current video start a countdown? (Scenario 2.1 vs 6)
    playerInstance.shouldAutoPlayNextVideo = () =>
        playerInstance.isAutoPlayAvailable()
        && !!playerInstance.autoPlayToggledOn
        && !!playerInstance.getNextSuggestedVideo();

    // --- End of the main video (called by onMainVideoEnded once post-roll ads are done) ---
    playerInstance.onAutoPlayVideoEnded = () => {
        // One end of video, one decision. The end-of-video flow can run twice for the same end (Firefox runs it again
        // when the player switches back from a post-roll ad); a countdown, transition or retry already under way owns it.
        if (overlay || isTransitioning || retryPending) {
            return;
        }

        // Feature unavailable or toggled off: the FP-271 end-of-video behaviour, unchanged (Scenario 6).
        if (!playerInstance.isAutoPlayAvailable() || !playerInstance.autoPlayToggledOn) {
            playerInstance.displaySuggestedVideos();
            return;
        }

        if (playerInstance.getNextSuggestedVideo()) {
            playerInstance.startAutoPlayCountdown();
            return;
        }

        // No next video. A null list means the last refresh failed: retry the now-current video's configUrl once at
        // this end and decide when it returns (Scenario 11.7). Success with a list -> countdown; failure -> end state
        // (Scenario 11.5). A successful but empty list is a normal end of queue: no retry, no warning (Scenario 11.8).
        if (playerInstance.suggestedVideosList === null && typeof playerInstance.generateSuggestedVideoList === 'function') {
            const player = playerInstance.domRef.player;
            retryPending = true;
            Promise.resolve(playerInstance.generateSuggestedVideoList()).then(() => {
                retryPending = false;
                // The viewer may have replayed the video or picked a tile while the request was in flight.
                if (!player.ended || isTransitioning || overlay) {
                    return;
                }
                if (playerInstance.shouldAutoPlayNextVideo()) {
                    playerInstance.startAutoPlayCountdown();
                } else {
                    playerInstance.displaySuggestedVideos();
                }
            });
            return;
        }

        playerInstance.debugMessage('Autoplay is on but the suggested-videos queue is empty; showing the end-of-video grid.');
        playerInstance.displaySuggestedVideos();
    };

    // --- Toggle button + persistence (FP-445 / Scenario 1, 5, 7) ---
    playerInstance.initAutoPlay = () => {
        const button = playerInstance.domRef.wrapper.querySelector('.fluid_control_autoplay');

        if (!playerInstance.isAutoPlayAvailable()) {
            if (autoPlayOptions().enabled && !isConfigured()) {
                console.warn('[FP_WARNING] autoPlayNextVideo is enabled but suggestedVideos.configUrl is not configured — feature disabled.');
            }
            if (button) {
                button.style.display = 'none';
            }
            return;
        }

        // New viewer: start from defaultState (defaults to true). A persisted preference, if any, is applied
        // afterwards by setPersistentSettings() -> applyPersistedAutoPlay().
        playerInstance.autoPlayToggledOn = autoPlayOptions().defaultState !== false;

        if (button) {
            toggleButton = button;
            button.style.display = 'inline-block';
            button.setAttribute('tabindex', '0');
            updateButton(button);
            playerInstance.trackEvent(
                playerInstance.domRef.player.parentNode,
                'click',
                '.fluid_control_autoplay',
                () => playerInstance.toggleAutoPlay(undefined, true)
            );

            // Remember whether focus came from a pointer (click) or the keyboard (Tab). Only keyboard focus makes
            // Space/Enter toggle autoplay (Scenario 9.2); the pointer case is handled like any other control button.
            button.addEventListener('pointerdown', () => { toggleFocusedByPointer = true; });
            button.addEventListener('blur', () => { toggleFocusedByPointer = false; });

            // The toggle is a <div>, so Space/Enter are wired explicitly. captureKey lets these keys through only for
            // keyboard focus; the check here also covers the case where captureKey is not attached (mouse outside
            // the player).
            button.addEventListener('keydown', (event) => {
                if (isActivationKey(event) && toggleHasKeyboardFocus()) {
                    event.preventDefault();
                    event.stopPropagation();
                    playerInstance.toggleAutoPlay(undefined, true);
                }
            });
        }

        const wrapper = playerInstance.domRef.wrapper;
        wrapper.addEventListener('mouseenter', () => { pointerOverPlayer = true; });
        wrapper.addEventListener('mouseleave', () => { pointerOverPlayer = false; });

        // Scenario 11.2 — tidy up if the player is destroyed mid-countdown or mid-transition.
        playerInstance.destructors.push(() => {
            transitionId += 1;
            stopCandidateCheck();
            detachPlayDuringCheck();
            teardownCountdown();
        });
    };

    function updateButton(button) {
        button = button || playerInstance.domRef.wrapper.querySelector('.fluid_control_autoplay');
        if (!button) {
            return;
        }

        const on = !!playerInstance.autoPlayToggledOn;
        const captions = playerInstance.displayOptions.captions || {};

        button.classList.toggle(BUTTON_OFF_CLASS, !on);
        button.setAttribute('role', 'switch');
        button.setAttribute('aria-checked', String(on));
        button.setAttribute('aria-label', 'Autoplay');
        button.title = on
            ? (captions.autoPlayOn || 'Autoplay is on')
            : (captions.autoPlayOff || 'Autoplay is off');
    }

    playerInstance.toggleAutoPlay = (forceState, manual = false) => {
        const next = typeof forceState === 'boolean' ? forceState : !playerInstance.autoPlayToggledOn;

        if (next === playerInstance.autoPlayToggledOn) {
            return;
        }

        playerInstance.autoPlayToggledOn = next;
        updateButton();

        if (manual) {
            persistAutoPlay(next);
        }

        emit('autoPlayToggled', { enabled: next });

        // Turning autoplay off during a countdown closes it and shows the grid (Scenario 5). Only autoPlayToggled is
        // reported: autoPlayCancelled is for Cancel and Escape (event table).
        if (!next && abortCountdown(false)) {
            playerInstance.displaySuggestedVideos();
        }
    };

    function persistAutoPlay(value) {
        try {
            if (playerInstance.displayOptions.layoutControls.persistentSettings.autoPlay && playerInstance.fluidStorage) {
                playerInstance.fluidStorage.fluidAutoPlay = value ? 'true' : 'false';
            }
        } catch (error) {
            // Storage unavailable (private mode, blocked) — mirror how other persisted settings behave.
        }
    }

    // Called from setPersistentSettings() for a returning viewer (Scenario 1.5 / 7.2).
    playerInstance.applyPersistedAutoPlay = () => {
        if (!playerInstance.isAutoPlayAvailable()) {
            return;
        }
        if (!playerInstance.displayOptions.layoutControls.persistentSettings.autoPlay) {
            return;
        }
        try {
            const stored = playerInstance.fluidStorage.fluidAutoPlay;
            if (typeof stored !== 'undefined') {
                playerInstance.autoPlayToggledOn = stored === 'true';
                updateButton();
            }
        } catch (error) {
            // ignore — fall back to defaultState already set in initAutoPlay()
        }
    };

    // --- Countdown overlay (FP-446 / Scenario 2, 8, 9, 10) ---
    playerInstance.startAutoPlayCountdown = () => {
        if (overlay || isTransitioning) {
            return;
        }

        nextVideo = playerInstance.getNextSuggestedVideo();

        if (!nextVideo) {
            // Queue legitimately exhausted — fall back to the existing end-of-video state (Scenario 11.8).
            playerInstance.displaySuggestedVideos();
            return;
        }

        // The suggested-videos grid is suppressed while the countdown runs (Scenario 2.5).
        playerInstance.hideSuggestedVideos();

        remainingSeconds = playerInstance.getAutoPlayCountdown();
        buildOverlay(nextVideo, shownSeconds());

        emit('autoPlayCountdownStarted', {
            nextVideoId: nextVideo.id,
            nextVideoTitle: nextVideo.title || PLACEHOLDER_TITLE,
            duration: remainingSeconds
        });

        // A single, non-ticking announcement (Scenario 9).
        announce(`Next video starts in ${shownSeconds()} seconds. Cancel or play now.`);

        // Check that the next video loads while the viewer reads the overlay, so a broken one costs no time later.
        startCandidateCheck(nextVideo);

        startTimer();
        attachVisibilityPause();
        attachReplayCancel();

        // Suppress auto-advance while the tab is hidden: if the countdown starts on a backgrounded tab, hold the
        // timer until the viewer returns (visibilitychange restarts it). Autoplay should not fire out of sight.
        if (document.hidden) {
            stopTimer();
        }
    };

    function buildOverlay(video, seconds) {
        removeOverlay();

        overlay = createElement('div', 'fluid_autoplay_overlay');
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', 'Autoplay next video');
        // Focusable by script and click only: a click on the overlay background keeps focus inside the player, so
        // Escape still applies to it (Scenario 3.1, 9).
        overlay.setAttribute('tabindex', '-1');

        const panel = createElement('div', 'fluid_autoplay_panel');

        panel.appendChild(createElement('span', 'fluid_autoplay_uptitle', 'Up next'));

        const thumb = createElement('div', 'fluid_autoplay_thumb');
        if (video.thumbnailUrl) {
            const image = document.createElement('img');
            image.src = video.thumbnailUrl;
            image.alt = '';
            image.className = 'fluid_autoplay_thumb_img';
            // Scenario 11.6 — a broken thumbnail degrades to the placeholder background, never a broken image.
            image.addEventListener('error', () => image.remove());
            thumb.appendChild(image);
        } else {
            console.warn('[FP_WARNING] Next suggested video has no thumbnailUrl; showing the placeholder background.');
        }
        panel.appendChild(thumb);

        if (!video.title) {
            console.warn('[FP_WARNING] Next suggested video has no title; showing the placeholder label.');
        }
        panel.appendChild(createElement('span', 'fluid_autoplay_title', video.title || PLACEHOLDER_TITLE));

        const timer = createElement('div', 'fluid_autoplay_timer');
        timer.appendChild(createElement('span', 'fluid_autoplay_seconds', String(seconds)));
        panel.appendChild(timer);

        const actions = createElement('div', 'fluid_autoplay_actions');

        const cancelButton = createElement('button', 'fluid_autoplay_cancel', 'Cancel');
        cancelButton.addEventListener('click', () => playerInstance.cancelAutoPlayCountdown());

        const playNowButton = createElement('button', 'fluid_autoplay_playnow', 'Play now');
        playNowButton.addEventListener('click', () => playerInstance.playAutoPlayNow());

        // Play now is the primary action; order in the DOM is Cancel then Play now (CSS places Play now on top in
        // portrait). Focus lands on Cancel when the overlay opens (Scenario 9).
        actions.append(cancelButton, playNowButton);
        panel.appendChild(actions);

        overlay.appendChild(panel);

        playerInstance.domRef.wrapper.appendChild(overlay);
        // Escape and Tab are listened to on the document so they still work when focus has left the overlay (e.g. to
        // <body>); keyIsForThisPlayer() decides whether a key is meant for this player.
        document.addEventListener('keydown', onOverlayKeydown);
        // Keep the control bar visible and above the overlay so autoplay can be toggled off mid-countdown (Scenario 5).
        playerInstance.domRef.wrapper.classList.add('fluid_autoplay_active');
        if (typeof playerInstance.showControlBar === 'function') {
            try { playerInstance.showControlBar({ type: 'userActive' }); } catch (error) { /* control bar is optional */ }
        }
        // Allow the open transition to run (respecting prefers-reduced-motion via CSS).
        requestAnimationFrame(() => overlay && overlay.classList.add(OPEN_CLASS));

        // Focus moves to Cancel only when it isn't somewhere else on the page (Scenario 9): a viewer typing in a
        // field outside the player keeps their focus, so their next space doesn't press Cancel.
        const active = document.activeElement;
        if (!active || active === document.body || active === document.documentElement || playerInstance.domRef.wrapper.contains(active)) {
            cancelButton.focus({ preventScroll: true });
        }
    }

    // Escape acts as Cancel; Tab is trapped between Cancel and Play now, and brings focus back into the overlay if it
    // had left it (Scenario 3.1, 9).
    function onOverlayKeydown(event) {
        if (!overlay || (event.key !== 'Escape' && event.key !== 'Tab') || !keyIsForThisPlayer()) {
            return;
        }

        if (event.key === 'Escape') {
            event.preventDefault();
            playerInstance.cancelAutoPlayCountdown();
            return;
        }

        if (event.key !== 'Tab') {
            return;
        }

        const focusable = Array.from(overlay.querySelectorAll('button')).filter(button => button.offsetParent !== null);
        if (!focusable.length) {
            return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (!focusable.includes(document.activeElement)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    // Whole seconds as shown to the viewer: 3.5 s left shows as 4.
    const shownSeconds = () => Math.ceil(Math.max(remainingSeconds, 0));

    // Counts down in steps: the fraction of a fractional countdown first (3.5 -> 3 after 0.5 s), then whole seconds.
    function startTimer() {
        stopTimer();
        const step = (remainingSeconds % 1) || 1;
        countdownTimer = window.setTimeout(() => {
            countdownTimer = null;
            remainingSeconds = Math.max(Math.round((remainingSeconds - step) * 1000) / 1000, 0);
            updateTimerText();
            if (remainingSeconds <= 0) {
                playerInstance.completeAutoPlay();
            } else {
                startTimer();
            }
        }, step * 1000);
    }

    function stopTimer() {
        if (countdownTimer !== null) {
            window.clearTimeout(countdownTimer);
            countdownTimer = null;
        }
    }

    function updateTimerText() {
        if (!overlay) {
            return;
        }
        const secondsEl = overlay.querySelector('.fluid_autoplay_seconds');
        if (secondsEl) {
            secondsEl.textContent = String(shownSeconds());
        }
    }

    // Pause/resume the countdown with tab visibility (Scenario 8).
    function attachVisibilityPause() {
        detachVisibilityPause();
        onVisibilityChange = () => {
            if (document.hidden) {
                stopTimer();
            } else if (overlay && countdownTimer === null && remainingSeconds > 0) {
                startTimer();
            }
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
    }

    function detachVisibilityPause() {
        if (onVisibilityChange) {
            document.removeEventListener('visibilitychange', onVisibilityChange);
            onVisibilityChange = null;
        }
    }

    // Playing or seeking the video that just ended means the viewer wants to keep watching it: close the countdown
    // without switching. Nothing else is emitted; when the replay ends, the end-of-video flow runs again.
    function onReplay() {
        if (!isTransitioning) {
            abortCountdown(false);
        }
    }

    function attachReplayCancel() {
        detachReplayCancel();
        playerInstance.domRef.player.addEventListener('play', onReplay);
        playerInstance.domRef.player.addEventListener('seeking', onReplay);
    }

    function detachReplayCancel() {
        playerInstance.domRef.player.removeEventListener('play', onReplay);
        playerInstance.domRef.player.removeEventListener('seeking', onReplay);
    }

    // --- Transitions and races (Scenario 2.6, 4, 11.3, 11.4) ---
    playerInstance.completeAutoPlay = () => {
        if (isTransitioning) {
            return;
        }
        const video = nextVideo;
        teardownCountdown();
        if (!video) {
            playerInstance.displaySuggestedVideos();
            return;
        }
        // autoPlayCompleted means "countdown completes and next video starts" (Event API table): it is emitted once a
        // next video is actually playing, for the item that played, and never when every candidate failed.
        transitionTo(video, true);
    };

    playerInstance.playAutoPlayNow = () => {
        if (isTransitioning) {
            return;
        }
        const video = nextVideo;
        const secondsLeft = shownSeconds();
        teardownCountdown();
        // Play now wins the race at zero: only autoPlayPlayNow is emitted, never autoPlayCompleted (Scenario 11.4).
        emit('autoPlayPlayNow', { remainingSeconds: secondsLeft });
        transitionTo(video);
    };

    // Cancel button and Escape (Scenario 3). Cancel wins the race at zero: autoplay does not trigger (Scenario 11.3).
    playerInstance.cancelAutoPlayCountdown = () => {
        if (abortCountdown(true)) {
            playerInstance.displaySuggestedVideos();
        }
    };

    // Closes a running countdown without switching video. Returns false if there was none. Only Cancel/Escape report
    // autoPlayCancelled (event table); toggling off and replaying close it silently.
    function abortCountdown(reportCancelled) {
        if (!isCountingDown() && !overlay) {
            return false;
        }
        const secondsLeft = shownSeconds();
        stopCandidateCheck();
        teardownCountdown();
        if (reportCancelled) {
            emit('autoPlayCancelled', { remainingSeconds: secondsLeft });
        }
        return true;
    }

    // Reuses the FP-271 click pipeline so the chained configUrl refresh happens exactly as for a manual click
    // (Scenario 2.7). Each candidate is checked before the player switches to it: a video that fails to load is
    // skipped without touching the player, so it never refreshes the suggested list, and when every candidate fails
    // the original video is still there in its end-of-video state (Scenario 11.1).
    function transitionTo(video, reportCompleted = false) {
        if (!video) {
            playerInstance.displaySuggestedVideos();
            return;
        }

        const batch = Array.isArray(playerInstance.suggestedVideosList) ? playerInstance.suggestedVideosList.slice() : [video];
        isTransitioning = true;
        transitionId += 1;
        playerInstance.toggleLoader(true);
        // Until the player switches, the viewer can still press Play on the video that just ended: stay on it.
        playerInstance.domRef.player.addEventListener('play', abandonTransition);
        attemptPlay(batch, 0, transitionId, reportCompleted);
    }

    function attemptPlay(batch, index, id, reportCompleted) {
        if (id !== transitionId) {
            return;
        }

        if (index >= batch.length) {
            console.warn('[FP_WARNING] All suggested videos failed to load; falling back to end-of-video state.');
            endTransition();
            playerInstance.displaySuggestedVideos();
            return;
        }

        const candidate = batch[index];
        checkCandidate(candidate).then((result) => {
            if (id !== transitionId) {
                return;
            }
            if (result === 'broken') {
                // No retry on the same item: move to the next (Scenario 11.1).
                attemptPlay(batch, index + 1, id, reportCompleted);
                return;
            }
            switchTo(candidate, () => attemptPlay(batch, index + 1, id, reportCompleted), reportCompleted);
        });
    }

    // Switches the player to the candidate and watches the load. Used when the check passed or could not tell (a
    // stream, or a browser that doesn't preload): if the load still fails, the walk goes on to the next item.
    function switchTo(candidate, onFailed, reportCompleted) {
        detachPlayDuringCheck();
        const player = playerInstance.domRef.player;
        let settled = false;
        let loadTimeout = null;

        const onError = () => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            onFailed();
        };

        const onPlaying = () => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            isTransitioning = false;
            stopCandidateCheck();
            if (reportCompleted) {
                emit('autoPlayCompleted', { nextVideoId: candidate.id });
            }
        };

        const cleanup = () => {
            if (loadTimeout !== null) {
                window.clearTimeout(loadTimeout);
                loadTimeout = null;
            }
            player.removeEventListener('error', onError);
            player.removeEventListener('playing', onPlaying);
        };

        player.addEventListener('error', onError, { once: true });
        player.addEventListener('playing', onPlaying, { once: true });
        // Some failures (a 404 that stalls on the loading spinner) never fire 'error'; time out and walk on so the
        // viewer is never left on an indefinite black screen (Scenario 11 — failed next-video load).
        loadTimeout = window.setTimeout(onError, LOAD_TIMEOUT_MS);

        try {
            playerInstance.clickSuggestedVideo(candidate.sources, candidate.subtitles, candidate.configUrl);
        } catch (error) {
            onError();
        }
    }

    // The viewer pressed Play on the ended video while a candidate was being checked.
    function abandonTransition() {
        transitionId += 1;
        stopCandidateCheck();
        endTransition();
    }

    function endTransition() {
        isTransitioning = false;
        stopCandidateCheck();
        detachPlayDuringCheck();
        playerInstance.toggleLoader(false);
    }

    function detachPlayDuringCheck() {
        playerInstance.domRef.player.removeEventListener('play', abandonTransition);
    }

    // --- Candidate check ---
    // Loads the candidate's metadata in a detached <video>, without touching the player. Resolves 'ok' (it loads),
    // 'broken' (the browser reports an error) or, after CHECK_WAIT_MS without an answer, 'unknown'. Only 'broken'
    // skips a candidate, so a browser that doesn't preload never loses a working video.
    function checkCandidate(candidate) {
        const source = candidate && Array.isArray(candidate.sources) ? candidate.sources[0] : null;
        if (!source || !source.url) {
            return Promise.resolve('broken');
        }
        // HLS and DASH need the player's streamers; a bare <video> can't tell whether they play.
        if (isStream(source)) {
            return Promise.resolve('unknown');
        }
        const check = startCandidateCheck(candidate);
        const wait = Math.max(CHECK_WAIT_MS - (Date.now() - check.startedAt), 0);
        return Promise.race([
            check.promise,
            new Promise((resolve) => window.setTimeout(() => resolve('unknown'), wait))
        ]);
    }

    const isStream = (source) => STREAMING_MIME.test(source.mimeType || '') || STREAMING_URL.test(source.url);

    function startCandidateCheck(candidate) {
        const source = candidate && Array.isArray(candidate.sources) ? candidate.sources[0] : null;
        if (!source || !source.url || isStream(source)) {
            return null;
        }
        if (candidateCheck && candidateCheck.url === source.url) {
            return candidateCheck;
        }
        stopCandidateCheck();

        const probe = document.createElement('video');
        probe.preload = 'metadata';
        probe.muted = true;

        const check = { url: source.url, startedAt: Date.now() };
        check.promise = new Promise((resolve) => {
            check.resolve = resolve;
            probe.addEventListener('loadedmetadata', () => resolve('ok'), { once: true });
            probe.addEventListener('error', () => resolve('broken'), { once: true });
        });
        // Once answered, stop the download.
        check.promise.then(() => {
            probe.removeAttribute('src');
            probe.load();
        });

        probe.src = source.url;
        candidateCheck = check;
        return check;
    }

    function stopCandidateCheck() {
        if (candidateCheck) {
            candidateCheck.resolve('unknown');
            candidateCheck = null;
        }
    }

    // --- Accessibility announcements (Scenario 9) ---
    function announce(message) {
        if (!liveRegion) {
            liveRegion = createElement('div', 'fluid_autoplay_live');
            liveRegion.setAttribute('aria-live', 'polite');
            liveRegion.setAttribute('role', 'status');
            playerInstance.domRef.wrapper.appendChild(liveRegion);
        }
        // Clear then set so assistive tech re-announces even if the text is unchanged.
        liveRegion.textContent = '';
        window.setTimeout(() => {
            if (liveRegion) {
                liveRegion.textContent = message;
            }
        }, 50);
    }

    function removeOverlay() {
        document.removeEventListener('keydown', onOverlayKeydown);
        if (overlay) {
            overlay.remove();
            overlay = null;
        }
        // Release the control bar override set in buildOverlay (Scenario 5).
        playerInstance.domRef.wrapper.classList.remove('fluid_autoplay_active');
    }

    // Stops the timer, detaches listeners and removes the overlay without triggering a transition or event.
    function teardownCountdown() {
        stopTimer();
        detachVisibilityPause();
        detachReplayCancel();
        removeOverlay();
        nextVideo = null;
        remainingSeconds = 0;
    }
}
