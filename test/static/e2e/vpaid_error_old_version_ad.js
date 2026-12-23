/**
 * VPAID creative that answers the handshake with version 1.0, which the player doesn't support.
 * Every call made by the player is recorded in window.parent.__vpaidCalls.
 */
var getVPAIDAd = function () {
    var calls = window.parent.__vpaidCalls = window.parent.__vpaidCalls || [];
    var ad = {};

    ['initAd', 'startAd', 'stopAd', 'skipAd', 'resizeAd', 'pauseAd', 'resumeAd', 'expandAd', 'collapseAd',
        'subscribe', 'unsubscribe'].forEach(function (name) {
        ad[name] = function () { calls.push(name); };
    });
    ad.handshakeVersion = function () { calls.push('handshakeVersion'); return '1.0'; };

    return ad;
};
