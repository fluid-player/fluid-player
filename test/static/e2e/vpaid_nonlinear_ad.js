/**
 * VPAID 2.0 non-linear (overlay) creative for E2E tests. It shows a coloured banner in its slot and records every
 * call made by the player in window.parent.__vpaidCalls. It answers initAd, startAd, stopAd, pauseAd and resumeAd
 * with the matching VPAID event. The test sends all other events with window.parent.__vpaidEmit(eventName, ...args).
 */
var getVPAIDAd = function () {
    var callbacks = {};
    var page = window.parent;
    var log = function (name, args) {
        page.__vpaidCalls = page.__vpaidCalls || [];
        page.__vpaidCalls.push({ name: name, args: args || [] });
    };
    var emit = function (eventName) {
        if (callbacks[eventName]) {
            callbacks[eventName].apply(null, Array.prototype.slice.call(arguments, 1));
        }
    };
    var emitLater = function (eventName) {
        setTimeout(function () { emit(eventName); }, 0);
    };

    page.__vpaidEmit = emit;

    return {
        handshakeVersion: function (version) {
            log('handshakeVersion', [version]);
            return '2.0';
        },
        initAd: function (width, height, viewMode, desiredBitrate, creativeData, environmentVars) {
            log('initAd', [Number(width), Number(height), viewMode, creativeData.AdParameters.trim()]);
            var banner = environmentVars.slot.ownerDocument.createElement('div');
            banner.id = 'vpaid-banner';
            banner.textContent = 'VPAID overlay';
            banner.style.cssText = 'background: #2f80ed; color: #fff; width: ' + width + 'px; height: ' + height + 'px;';
            environmentVars.slot.appendChild(banner);
            emitLater('AdLoaded');
        },
        startAd: function () { log('startAd'); emitLater('AdStarted'); },
        stopAd: function () { log('stopAd'); emitLater('AdStopped'); },
        skipAd: function () { log('skipAd'); },
        resizeAd: function () { log('resizeAd'); },
        pauseAd: function () { log('pauseAd'); emitLater('AdPaused'); },
        resumeAd: function () { log('resumeAd'); emitLater('AdPlaying'); },
        expandAd: function () { log('expandAd'); },
        collapseAd: function () { log('collapseAd'); },
        subscribe: function (callback, eventName, context) { callbacks[eventName] = callback.bind(context); },
        unsubscribe: function (callback, eventName) { delete callbacks[eventName]; },
        getAdLinear: function () { return false; },
        getAdWidth: function () { return 0; },
        getAdHeight: function () { return 0; },
        getAdExpanded: function () { return false; },
        getAdSkippableState: function () { return false; },
        getAdRemainingTime: function () { return -2; },
        getAdDuration: function () { return -2; },
        getAdVolume: function () { return 1; },
        getAdCompanions: function () { return ''; },
        getAdIcons: function () { return false; },
        setAdVolume: function () {}
    };
};
