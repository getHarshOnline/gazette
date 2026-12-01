// SPDX-License-Identifier: Apache-2.0
// Basic-consent Google Analytics transport. Importing this module has no browser effects.
// Theme owns consent UI/persistence and when semantic events occur; this is not legal approval.

export const events = Object.freeze([
  'content_view', 'cross_site_navigate', 'cta_view', 'cta_click',
  'intake_start', 'subscribe_start', 'discussion_open',
  'read_depth', 'video_open', 'video_start', 'video_progress', 'video_complete',
  'link_open',
]);

const owners = new WeakSet();
const layerName = 'gazetteAnalyticsData';
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

export class AnalyticsError extends Error {
  constructor(code) {
    super(code);
    this.name = 'AnalyticsError';
    this.code = code;
  }
}

function fail(code) { throw new AnalyticsError(code); }

function record(value, allowed, required) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('analytics_shape');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).some(key => typeof key !== 'string' || !allowed.includes(key)
      || !own(fields[key], 'value') || !fields[key].enumerable)
      || required.some(key => !own(fields, key))) fail('analytics_shape');
}

function integer(value, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) fail('analytics_limit');
  return value;
}

function publicPage(value) {
  if (typeof value !== 'string' || value.length > 1000 || !/^https?:\/\//.test(value)
      || /[\s\\?#\u0000-\u001f\u007f]/u.test(value)
      || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(value)) fail('analytics_page_url');
  let parsed;
  try { parsed = new URL(value); } catch { fail('analytics_page_url'); }
  if (!parsed.hostname || parsed.username || parsed.password || parsed.href !== value) {
    fail('analytics_page_url');
  }
  return value; // Preserve the caller's exact resolved public route, never reconstruct a URL.
}

function campaignFields(campaign) {
  const keys = ['source', 'medium', 'name', 'content'];
  record(campaign, keys, keys);
  const fields = {};
  for (const key of keys) {
    const value = campaign[key];
    if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)) {
      fail('analytics_campaign');
    }
    fields['campaign_' + key] = value;
  }
  return fields;
}

function analyticsLabel(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)
      || /[^a-z0-9_-]/.test(value)) fail('analytics_coordinate');
  return value;
}

function publicDomain(value, maximum = 253) {
  if (typeof value !== 'string' || value.length > maximum || /[^a-z0-9.-]/.test(value)
      || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)
      || /\.(?:test|example|invalid|localhost|local|internal)$/.test(value)) {
    fail('analytics_domain');
  }
  return value;
}

function coordinates(name, value) {
  const hasPercent = name === 'read_depth' || name === 'video_progress';
  const hasVideo = name.startsWith('video_');
  const required = ['site', 'content_id'];
  if (hasPercent) required.push('percent');
  if (hasVideo) required.push('video');
  if (name === 'link_open') required.push('button');
  const allowed = ['site', 'content_id', 'journey', 'button', 'placement'];
  if (hasPercent) allowed.push('percent');
  if (hasVideo) allowed.push('video');
  if (name === 'intake_start') allowed.push('origin_site', 'origin_content_id', 'origin_button');
  if (name === 'link_open') allowed.push('destination_host');
  record(value, allowed, required);
  const result = {};
  for (const field of ['site', 'content_id', 'journey', 'origin_site', 'origin_content_id']) {
    if (!own(value, field)) continue;
    const selected = value[field];
    // Keep already-public keys within the transport alphabet and length.
    const pattern = /^[A-Za-z][A-Za-z0-9_-]*:[A-Za-z0-9][A-Za-z0-9._/-]*$/;
    if (typeof selected !== 'string' || selected.length > 128 || /[^\x21-\x7e]/.test(selected) || !pattern.test(selected)
        || ((field === 'site' || field === 'origin_site') && !selected.startsWith('site:'))
        || (field === 'journey' && !selected.startsWith('journey:'))) fail('analytics_coordinate');
    result[field] = selected;
  }
  for (const field of ['button', 'placement', 'origin_button']) {
    if (!own(value, field)) continue;
    const selected = analyticsLabel(value[field]);
    if (!/^[a-z]/.test(selected)) fail('analytics_coordinate');
    result[field] = selected;
  }
  if (own(value, 'destination_host')) result.destination_host = publicDomain(value.destination_host, 100);
  if (hasPercent) {
    const percent = value.percent;
    if (![25, 50, 75].includes(percent) && !(name === 'read_depth' && percent === 100)) fail('analytics_coordinate');
    result.percent = percent;
  }
  if (hasVideo) {
    const video = value.video;
    if (typeof video !== 'string' || !validVideo(name, video, result.content_id)) fail('analytics_coordinate');
    result.video = video;
  }
  return Object.freeze(result);
}

function validVideo(name, video, content) {
  if (name === 'video_open') return video.length === 11 && /^[A-Za-z0-9_-]{11}$/.test(video);
  const prefix = `${content}#component-`;
  return video.length <= 100 && video.startsWith(prefix) && !/[^\x21-\x7e]/.test(video)
    && /^(?:[a-z][a-z0-9-]*-)?[1-9][0-9]*$/.test(video.slice(prefix.length));
}

function completionFields(transport) {
  if (transport === undefined) return {};
  record(transport, ['onProcessed'], ['onProcessed']);
  const { onProcessed } = transport;
  if (typeof onProcessed !== 'function') fail('analytics_shape');
  return { event_callback: onProcessed, event_timeout: 500 };
}

/**
 * Explicitly create one controller per document. No tag, timers, storage or listeners are
 * created until grant(). publicPageUrl must come from the resolved public route, not the DOM.
 * A competing Google tag/layer is refused, never adopted or overwritten.
 */
export function createAnalytics(configuration, browser = globalThis) {
  record(configuration, ['measurementId', 'publicPageUrl', 'campaign', 'referrerDomain',
    'contentGroup', 'release', 'maxEvents', 'loadTimeoutMs'],
    ['measurementId', 'publicPageUrl']);
  const { measurementId } = configuration;
  if (typeof measurementId !== 'string' || /[^A-Z0-9-]/.test(measurementId)
      || !/^G-[A-Z0-9]{1,62}$/.test(measurementId)) {
    fail('analytics_measurement_id');
  }
  const page = publicPage(configuration.publicPageUrl);
  const campaign = own(configuration, 'campaign') ? campaignFields(configuration.campaign) : null;
  const referringDomain = own(configuration, 'referrerDomain') ? publicDomain(configuration.referrerDomain) : '';
  const pageReferrer = referringDomain && referringDomain !== new URL(page).hostname
    ? `https://${referringDomain}/` : '';
  const pageFields = { page_location: page, page_title: '', page_referrer: pageReferrer };
  if (own(configuration, 'contentGroup')) pageFields.content_group = analyticsLabel(configuration.contentGroup);
  if (own(configuration, 'release')) pageFields.release = analyticsLabel(configuration.release);
  const streamFields = {
    ...pageFields,
    send_page_view: false,
    ignore_referrer: !pageReferrer,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  };
  const maxEvents = integer(own(configuration, 'maxEvents') ? configuration.maxEvents : 1000, 1000);
  const timeout = integer(own(configuration, 'loadTimeoutMs') ? configuration.loadTimeoutMs : 10_000, 30_000);
  const document = browser?.document;
  if (!document?.head || typeof document.head.appendChild !== 'function'
      || typeof document.createElement !== 'function' || typeof document.querySelector !== 'function'
      || typeof browser.setTimeout !== 'function' || typeof browser.clearTimeout !== 'function') {
    fail('analytics_environment');
  }
  const disable = `ga-disable-${measurementId}`;
  function vacant() {
    if (['dataLayer', 'gtag', 'google_tag_manager', 'google_tag_data', layerName, disable]
      .some(key => key in browser)
      || document.querySelector('script[src*="googletagmanager.com"], script[src*="google-analytics.com"]')) {
      fail('analytics_ownership');
    }
  }
  if (owners.has(browser)) fail('analytics_ownership');
  vacant();
  owners.add(browser);

  let consent = 'withheld';
  let tag = 'not-requested';
  let submitted = 0;
  let layer;
  let pending;
  let finish;
  let timer;
  let script;
  const status = () => Object.freeze({
    consent, tag, eventsSubmitted: submitted, mayHaveEffects: tag !== 'not-requested',
  });
  function command() {
    if (consent !== 'granted' || browser[layerName] !== layer || browser[disable] !== false) {
      fail('analytics_ownership');
    }
    layer.push(arguments);
  }
  function clearLoad() {
    if (timer !== undefined) browser.clearTimeout(timer);
    if (script) { script.onload = null; script.onerror = null; }
  }
  function stop() {
    consent = 'withdrawn';
    // Google's documented opt-out switch suppresses future cookie/send attempts. It
    // cannot recall a requested tag, submitted event or already-dispatched network effect.
    browser[disable] = true;
    clearLoad();
    if (finish) { finish.resolve(status()); finish = undefined; }
    return status();
  }

  return Object.freeze({
    status,
    /** The caller supplies consent and can recheck it immediately before provider configuration. */
    grant(stillAllowed = () => true) {
      if (consent === 'withdrawn') return Promise.reject(new AnalyticsError('analytics_new_document_required'));
      if (tag === 'failed') return Promise.reject(new AnalyticsError('analytics_load'));
      if (pending) return pending;
      if (!stillAllowed()) return Promise.resolve(status());
      vacant(); // A tag introduced after creation is still not ours to adopt.
      consent = 'granted';
      layer = [];
      browser[layerName] = layer;
      browser[disable] = false;
      pending = new Promise((resolve, reject) => { finish = { resolve, reject }; });
      const failed = () => {
        if (!finish) return; // A withdrawn/completed load never revives an earlier epoch.
        tag = 'failed';
        browser[disable] = true;
        clearLoad();
        if (finish) { finish.reject(new AnalyticsError('analytics_load')); finish = undefined; }
      };
      try {
        script = document.createElement('script');
        script.async = true;
        script.referrerPolicy = 'no-referrer';
        script.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}&l=${layerName}`;
        script.onload = () => {
          if (consent !== 'granted' || !finish) return;
          if (browser[layerName] !== layer || browser[disable] !== false) { failed(); return; }
          try {
            if (!stillAllowed()) { stop(); return; }
            // Basic consent loads no tag before Allow and sends no denied measurement.
            command('consent', 'default', {
              analytics_storage: 'denied', ad_storage: 'denied',
              ad_user_data: 'denied', ad_personalization: 'denied',
            });
            // The grant can initialize measurement before stream configuration.
            command('set', { ...streamFields, ...campaign, cookie_domain: 'none' });
            command('consent', 'update', { analytics_storage: 'granted' });
            command('js', new Date());
            command('config', measurementId, streamFields);
            tag = 'loaded';
            clearLoad();
            finish.resolve(status());
            finish = undefined;
          } catch { failed(); }
        };
        script.onerror = failed;
        timer = browser.setTimeout(failed, timeout);
        tag = 'loading';
        document.head.appendChild(script);
      } catch { failed(); }
      return pending;
    },
    /** Terminal in this document: new consent needs a fresh document, never queued replay. */
    withdraw: stop,
    /** Submit an event with its bounded public coordinates. */
    event(name, value, transport) {
      if (!events.includes(name)) fail('analytics_event');
      const selected = coordinates(name, value);
      const completion = completionFields(transport);
      if (consent !== 'granted') return Object.freeze({ submitted: false, reason: consent });
      if (tag !== 'loaded') return Object.freeze({ submitted: false, reason: tag });
      if (browser[layerName] !== layer || browser[disable] !== false) {
        stop();
        fail('analytics_ownership');
      }
      if (submitted >= maxEvents) fail('analytics_limit');
      // Count an offered native command, not confirmed remote delivery. Event-specific
      // privacy fields override defaults even if the browser address changes meanwhile.
      submitted++;
      try {
        command('event', name, {
          ...selected, ...pageFields, send_to: measurementId, ...completion,
        });
      } catch {
        stop();
        fail('analytics_transport');
      }
      return Object.freeze({ submitted: true });
    },
  });
}
