/**
 * VPAID 2.0 linear creative for E2E tests of viewer interaction. It plays a real ad video in the player's video slot
 * and shows a button in the ad slot for each interaction event (data-vpaid-event) the creative can report.
 * Every call made by the player is recorded in window.parent.__vpaidCalls.
 */
var getVPAIDAd = function () {
    var listeners = {};
    var env = {};

    var log = function (name) {
        var calls = window.parent.__vpaidCalls = window.parent.__vpaidCalls || [];
        calls.push(name);
    };
    var emit = function (eventName, args) {
        (listeners[eventName] || []).slice().forEach(function (listener) {
            listener.fn.apply(listener.scope, args || []);
        });
    };
    var addButton = function (id, eventName, args) {
        var button = document.createElement('button');
        button.textContent = id;
        button.setAttribute('data-vpaid-event', id);
        button.onclick = function (e) {
            e.stopPropagation();
            emit(eventName, args);
        };
        env.slot.appendChild(button);
    };
    var onEnded = function () {
        emit('AdVideoComplete');
        emit('AdStopped');
    };
    var release = function () {
        env.videoSlot.removeEventListener('ended', onEnded);
    };

    return {
        handshakeVersion: function () { return '2.0'; },
        initAd: function (width, height, viewMode, desiredBitrate, creativeData, environmentVars) {
            env = environmentVars;
            // AdClickThru arguments: url, id, playerHandles
            addButton('click-player-handles', 'AdClickThru', ['', '', true]);
            addButton('click-ad-handles', 'AdClickThru', ['', '', false]);
            addButton('accept-invitation', 'AdUserAcceptInvitation');
            addButton('minimize', 'AdUserMinimize');
            addButton('close', 'AdUserClose');
            addButton('click-player-handles-own-url', 'AdClickThru', ['http://www.example.com/ad-landing', '', true]);
            addButton('click-player-handles-invalid-url', 'AdClickThru', ['http://[CLICK_URL]', '', true]);
            addButton('click-ad-handles-own-url', 'AdClickThru', ['http://www.example.com/ad-landing', '', false]);
            env.videoSlot.addEventListener('ended', onEnded);
            env.videoSlot.src = '/static/media/ad_15s.mp4';
            setTimeout(function () { emit('AdLoaded'); }, 0);
        },
        startAd: function () {
            log('startAd');
            env.videoSlot.play().then(function () {
                emit('AdStarted');
                emit('AdImpression');
                emit('AdVideoStart');
            });
        },
        stopAd: function () { log('stopAd'); release(); emit('AdStopped'); },
        skipAd: function () { log('skipAd'); release(); emit('AdSkipped'); },
        pauseAd: function () { log('pauseAd'); env.videoSlot.pause(); emit('AdPaused'); },
        resumeAd: function () {
            log('resumeAd');
            env.videoSlot.play().then(function () { emit('AdPlaying'); });
        },
        resizeAd: function () {},
        expandAd: function () {},
        collapseAd: function () {},
        subscribe: function (fn, eventName, scope) {
            (listeners[eventName] = listeners[eventName] || []).push({ fn: fn, scope: scope });
        },
        unsubscribe: function (fn, eventName) {
            listeners[eventName] = (listeners[eventName] || []).filter(function (listener) { return listener.fn !== fn; });
        },
        getAdLinear: function () { return true; },
        getAdWidth: function () { return env.slot.offsetWidth; },
        getAdHeight: function () { return env.slot.offsetHeight; },
        getAdExpanded: function () { return false; },
        getAdSkippableState: function () { return true; },
        getAdRemainingTime: function () { return env.videoSlot.duration - env.videoSlot.currentTime; },
        getAdDuration: function () { return env.videoSlot.duration; },
        getAdVolume: function () { return env.videoSlot.volume; },
        getAdCompanions: function () { return ''; },
        getAdIcons: function () { return false; },
        setAdVolume: function (volume) { env.videoSlot.volume = volume; }
    };
};
