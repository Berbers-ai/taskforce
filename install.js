/* Installatiepagina voor TaskForce: toont de juiste manier om de app op je telefoon te zetten. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var ua = navigator.userAgent;
  var isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isAndroid = /Android/.test(ua);
  var inApp = /FBAN|FBAV|Instagram|Line\/|WhatsApp|GSA\/|; wv\)|Snapchat|LinkedInApp|Twitter|MicroMessenger/.test(ua);
  var standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  // Een link met #key=… meegestuurd? Bewaren, zodat de app de lijst meteen kent.
  var m = /^#key=([0-9a-f]{64})$/.exec(location.hash);
  if (m) {
    try { localStorage.setItem('tf-key', m[1]); } catch (e) {}
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
    $('key-note').hidden = false;
  }

  if (standalone) { $('installed').hidden = false; return; }

  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferred = e;
    $('install-btn').hidden = false; $('other').hidden = true; $('inapp').hidden = true;
  });
  window.addEventListener('appinstalled', function () {
    $('install-btn').hidden = true; $('installed').hidden = false;
  });
  $('install-btn').addEventListener('click', function () {
    if (!deferred) return;
    deferred.prompt();
    deferred.userChoice.then(function (c) { if (c.outcome === 'accepted') { $('install-btn').hidden = true; $('installed').hidden = false; } deferred = null; });
  });

  if (isIOS) {
    $('ios').hidden = false;
    // Op iPhone kan alleen Safari een app op het beginscherm zetten
    if (inApp || /CriOS|FxiOS|EdgiOS/.test(ua)) $('ios-safari-step').hidden = false;
  } else if (isAndroid && inApp) {
    var url = location.href.replace(/^https?:\/\//, '').replace(/#.*$/, '');
    $('open-chrome').href = 'intent://' + url + '#Intent;scheme=https;package=com.android.chrome;end';
    $('inapp').hidden = false;
  } else {
    // Even wachten of de browser zelf een installatieknop aanbiedt; zo niet, uitleg tonen
    setTimeout(function () { if (!deferred) $('other').hidden = false; }, 1500);
  }

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('service-worker.js').catch(function () {});
})();
