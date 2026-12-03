/* Shared with the app. Only fixed event names and anonymous usage metadata leave the browser. */
(function () {
  'use strict';
  var host = window.location.hostname;
  if (!['safesight.ca', 'www.safesight.ca', 'app.safesight.ca'].includes(host) ||
      navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true) return;
  var surface = host === 'app.safesight.ca' ? 'app' : 'website';
  function health(key, value) { if (document.documentElement) document.documentElement.setAttribute('data-analytics-' + key, value); }
  health('version', '20261203');
  var events = new Set(['$pageview', '$exception', 'app_opened', 'contact_clicked',
    'inquiry_prepared', 'inquiry_copied', 'inquiry_downloaded', 'inquiry_email_opened',
    'sign_in_started', 'assistant_turn_started', 'assistant_turn_completed',
    'evidence_saved', 'report_started', 'report_submitted', 'record_decision_completed']);
  var codes = new Set(['unexpected_error', 'unhandled_rejection', 'sign_in_failed',
    'assistant_failed', 'assistant_unavailable', 'decision_failed', 'inquiry_copy_failed']);
  var actions = new Set(['approve', 'accept_repair', 'submit_repair', 'evidence_added',
    'request_evidence', 'reopen', 'request_rework', 'dismiss']);
  var sitePages = new Set(['/', '/about/', '/contact/', '/privacy/', '/research/', '/technology/']);
  var appPages = new Set(['today', 'shift', 'review', 'actions', 'places', 'documents', 'checklists', 'assistant']);
  function page() {
    var p = window.location.pathname;
    if (surface === 'website') {
      if (!p.endsWith('/')) p += '/';
      return sitePages.has(p) ? p : '/other/';
    }
    if (['/', '/login', '/account', '/alerts', '/projects/new'].includes(p)) return p;
    if (/^\/records\/[^/]+\/?$/.test(p)) return '/records/:record';
    if (/^\/checklists\/[^/]+\/?$/.test(p)) return '/checklists/:checklist';
    var match = /^\/p\/[^/]+(?:\/([^/]+))?/.exec(p);
    if (match) return '/p/:project/' + (match[1] === 'setup' ? 'setup' : appPages.has(match[1]) ? match[1] : 'home');
    return '/other';
  }
  // Rebuild properties from an allowlist, including SDK-generated properties.
  function filter(event) {
    if (!event || !events.has(event.event)) return null;
    health('filtered', 'true');
    var raw = event.properties || {};
    var safe = { surface: surface, page: page(), $current_url: window.location.origin + page(),
      $pathname: page(), $host: host, $title: surface === 'app' ? 'SafeSight app' : 'SafeSight website',
      $process_person_profile: false, $epp: false, $cookieless_mode: true,
      token: 'phc_rfkckTUCYKfyCj79cDn8oEZaK9tGKcWBf8eRK7yCeP7g' };
    ['distinct_id', '$device_id', '$session_id', '$window_id', '$lib', '$lib_version',
      '$browser', '$browser_version', '$os', '$device_type', '$is_identified'].forEach(function (key) {
      if (typeof raw[key] === 'string' || typeof raw[key] === 'boolean') safe[key] = raw[key];
    });
    if (surface === 'website') {
      try { safe.$referring_domain = document.referrer ? new URL(document.referrer).hostname : '$direct'; } catch (_) {}
    }
    if (['text', 'voice', 'qr'].includes(raw.input_mode)) safe.input_mode = raw.input_mode;
    if (['photo', 'voice_note'].includes(raw.evidence_kind)) safe.evidence_kind = raw.evidence_kind;
    if (actions.has(raw.action)) safe.action = raw.action;
    if (typeof raw.duration_ms === 'number' && Number.isFinite(raw.duration_ms)) safe.duration_ms = Math.min(600000, Math.max(0, Math.round(raw.duration_ms)));
    if (event.event === '$exception') {
      var code = codes.has(raw.error_code) ? raw.error_code : 'unexpected_error';
      safe.error_code = code;
      safe.$exception_list = [{ type: 'SafeSightClientError', value: code, mechanism: { handled: true, synthetic: true } }];
      safe.$exception_fingerprint = surface + ':' + page() + ':' + code;
    }
    var result = { event: event.event, properties: safe };
    if (event.uuid) result.uuid = event.uuid;
    if (event.timestamp) result.timestamp = event.timestamp;
    return result;
  }
  // PostHog's documented asynchronous snippet queue, limited to capture.
  var sdk = window.posthog;
  if (!sdk) {
    sdk = [];
    sdk._i = [];
    sdk.__SV = 1;
    sdk.people = [];
    sdk.capture = function () { sdk.push(['capture'].concat(Array.prototype.slice.call(arguments))); };
    window.posthog = sdk;
    sdk._i.push(['phc_rfkckTUCYKfyCj79cDn8oEZaK9tGKcWBf8eRK7yCeP7g', {
      api_host: 'https://us.i.posthog.com', ui_host: 'https://us.posthog.com', defaults: '2026-08-30',
      cookieless_mode: 'always', person_profiles: 'never', autocapture: false,
      capture_pageview: false, capture_pageleave: false, capture_dead_clicks: false,
      capture_heatmaps: false, capture_performance: false, capture_exceptions: false,
      disable_session_recording: true, disable_surveys: true,
      advanced_disable_feature_flags: true, respect_dnt: true, before_send: filter
      , request_batching: false, loaded: function () { health('ready', 'true'); },
      on_request_error: function (response) { health('request-error', String(response.status || 'unknown')); }
    }, 'posthog']);
    var script = document.createElement('script');
    script.src = 'https://us-assets.i.posthog.com/static/array.js';
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = function () { health('sdk-loaded', 'true'); };
    script.onerror = function () { health('sdk-loaded', 'blocked'); };
    document.head.appendChild(script);
  }
  function capture(name, properties) {
    if (!events.has(name)) return;
    health('queued', 'true');
    try { window.posthog.capture(name, properties || {}); } catch (_) { /* Analytics cannot interrupt work. */ }
  }
  window.addEventListener('safesight:analytics', function (event) {
    if (event.detail) capture(event.detail.name, event.detail.properties);
  });
  window.addEventListener('error', function () { capture('$exception', { error_code: 'unexpected_error' }); });
  window.addEventListener('unhandledrejection', function () { capture('$exception', { error_code: 'unhandled_rejection' }); });
  if (surface === 'website') document.addEventListener('click', function (event) {
    var link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link) return;
    try {
      var target = new URL(link.href, window.location.origin);
      if (target.hostname === 'app.safesight.ca') capture('app_opened');
      else if (target.protocol === 'mailto:') capture(link.closest('.draft-preview') ? 'inquiry_email_opened' : 'contact_clicked');
      else if (target.hostname === host && target.pathname === '/contact/') capture('contact_clicked');
    } catch (_) {}
  });
})();
