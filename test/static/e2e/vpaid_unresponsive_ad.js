/**
 * VPAID 2.0 linear creative for E2E tests of vpaidTimeout. It plays a real 15s ad video in the player's video slot.
 * The page URL decides which calls of the player it doesn't answer, for example ?ignore=startAd,pauseAd
 * With ?startDelay=1000 it answers startAd after that many milliseconds.
 * Every call made by the player is recorded in window.parent.__vpaidCalls.
 */
var getVPAIDAd = function () {
    var params = new URLSearchParams(window.parent.location.search);
    var ignored = (params.get('ignore') || '').split(',');
    var listeners = {};
    var videoSlot;
    var startTimer;

    var emit = function (eventName) {
        (listeners[eventName] || []).slice().forEach(function (listener) {
            listener.fn.call(listener.scope);
        });
    };
    // Records the call, and only answers it when the creative should not ignore it
    var respond = function (name, answer) {
        return function () {
            var calls = window.parent.__vpaidCalls = window.parent.__vpaidCalls || [];
            calls.push(name);
            if (ignored.indexOf(name) === -1) {
                answer();
            }
        };
    };

    return {
        handshakeVersion: function () { return '2.0'; },
        initAd: function (width, height, viewMode, desiredBitrate, creativeData, environmentVars) {
            videoSlot = environmentVars.videoSlot;
            videoSlot.src = '/static/media/ad_15s.mp4';
            setTimeout(function () { emit('AdLoaded'); }, 0);
        },
        startAd: respond('startAd', function () {
            startTimer = setTimeout(function () {
                videoSlot.play().then(function () {
                    emit('AdStarted');
                    emit('AdImpression');
                    emit('AdVideoStart');
                });
            }, Number(params.get('startDelay')));
        }),
        stopAd: respond('stopAd', function () { clearTimeout(startTimer); videoSlot.pause(); emit('AdStopped'); }),
        skipAd: respond('skipAd', function () { emit('AdSkipped'); }),
        pauseAd: respond('pauseAd', function () { videoSlot.pause(); emit('AdPaused'); }),
        resumeAd: respond('resumeAd', function () {
            videoSlot.play().then(function () { emit('AdPlaying'); });
        }),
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
        getAdWidth: function () { return videoSlot.offsetWidth; },
        getAdHeight: function () { return videoSlot.offsetHeight; },
        getAdExpanded: function () { return false; },
        getAdSkippableState: function () { return true; },
        getAdRemainingTime: function () { return videoSlot.duration - videoSlot.currentTime; },
        getAdDuration: function () { return videoSlot.duration; },
        getAdVolume: function () { return videoSlot.volume; },
        getAdCompanions: function () { return ''; },
        getAdIcons: function () { return false; },
        setAdVolume: function (volume) { videoSlot.volume = volume; }
    };
};
