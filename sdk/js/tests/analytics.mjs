// Local lifecycle/command-shape proof only: no Google service or hosted-readiness claim.
import assert from 'node:assert/strict';
import test from 'node:test';
import { AnalyticsError, createAnalytics, events } from '../analytics/index.mjs';

const configuration = { measurementId: 'G-ABC123', publicPageUrl: 'https://example.test/article/' };
const coordinates = { site: 'site:one', content_id: 'article:one', journey: 'journey:read', button: 'read-more' };
const youtubeVideo = 'aB9-zY3_Xw0';
const nativeVideo = `${coordinates.content_id}#component-1`;
const code = expected => error => error instanceof AnalyticsError && error.code === expected;

function browser() {
  const scripts = [];
  const timers = new Map();
  let nextTimer = 0;
  const document = {
    head: { appendChild(script) { scripts.push(script); } },
    createElement(name) { assert.equal(name, 'script'); return {}; },
    querySelector() { return null; },
  };
  // Reading ambient page/form/browser data would fail this real module invocation.
  for (const field of ['title', 'referrer', 'location', 'cookie']) {
    Object.defineProperty(document, field, { get() { throw new Error(`private DOM read: ${field}`); } });
  }
  const host = {
    document,
    setTimeout(callback, milliseconds) { timers.set(++nextTimer, { callback, milliseconds }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  };
  for (const field of ['location', 'localStorage', 'sessionStorage', 'navigator']) {
    Object.defineProperty(host, field, { get() { throw new Error(`private browser read: ${field}`); } });
  }
  return { host, scripts, timers };
}

const commands = host => Array.from(host.gazetteAnalyticsData ?? [], args => Array.from(args));

test('a revoked choice before tag load prevents provider configuration', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  let allowed = true;
  const pending = controller.grant(() => allowed);
  allowed = false;
  scripts[0].onload();
  assert.equal((await pending).consent, 'withdrawn');
  assert.deepEqual(commands(host), []);
});

test('import and creation do not touch global browser state, load tags or infer consent', async () => {
  const globals = ['window', 'document', 'dataLayer', 'gtag', 'localStorage', 'sessionStorage'];
  const before = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  try {
    for (const key of globals) Object.defineProperty(globalThis, key, {
      configurable: true,
      get() { assert.fail(`import read ${key}`); },
      set() { assert.fail(`import wrote ${key}`); },
    });
    await import('../analytics/index.mjs?import-effects-proof');
  } finally {
    for (const [key, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
  const { host, scripts, timers } = browser();
  const controller = createAnalytics(configuration, host);
  assert.deepEqual(controller.status(), { consent: 'withheld', tag: 'not-requested', eventsSubmitted: 0, mayHaveEffects: false });
  assert.deepEqual(controller.event('content_view', coordinates), { submitted: false, reason: 'withheld' });
  assert.equal(scripts.length, 0);
  assert.equal(timers.size, 0);
  assert.equal('gazetteAnalyticsData' in host, false);
  assert.equal('ga-disable-G-ABC123' in host, false);
});

test('explicit grant loads one exact Google tag and emits no initial or queued pageview', async () => {
  const { host, scripts, timers } = browser();
  const controller = createAnalytics(configuration, host);
  const pending = controller.grant();
  assert.equal(controller.grant(), pending);
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, 'https://www.googletagmanager.com/gtag/js?id=G-ABC123&l=gazetteAnalyticsData');
  assert.equal(scripts[0].async, true);
  assert.equal(scripts[0].referrerPolicy, 'no-referrer');
  assert.deepEqual(commands(host), []);
  assert.deepEqual(controller.event('content_view', coordinates), { submitted: false, reason: 'loading' });
  scripts[0].onload();
  assert.equal((await pending).tag, 'loaded');
  assert.equal(timers.size, 0);
  const native = commands(host);
  assert.deepEqual(native[0], ['consent', 'default', {
    analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied',
  }]);
  const streamFields = {
    send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
    page_location: configuration.publicPageUrl, page_title: '', page_referrer: '', ignore_referrer: true,
  };
  assert.deepEqual(native[1], ['set', { ...streamFields, cookie_domain: 'none' }]);
  assert.deepEqual(native[2], ['consent', 'update', { analytics_storage: 'granted' }]);
  assert.equal(native[3][0], 'js');
  assert.ok(native[3][1] instanceof Date);
  assert.deepEqual(native[4], ['config', 'G-ABC123', streamFields]);
  assert.equal(native.length, 5, 'events before readiness were dropped, not replayed');
  assert.equal(native.some(item => item[0] === 'event'), false);
});

test('only the declared events submit bounded copied public coordinates to the exact selected ID', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  const payloads = {
    content_view: {},
    cross_site_navigate: {},
    cta_view: {},
    cta_click: {},
    intake_start: {},
    subscribe_start: {},
    discussion_open: {},
    read_depth: { percent: 100 },
    video_open: { video: youtubeVideo },
    video_start: { video: nativeVideo },
    video_progress: { video: nativeVideo, percent: 25 },
    video_complete: { video: nativeVideo },
    link_open: { button: 'documentation', destination_host: 'docs.example.org' },
  };
  assert.deepEqual(events, Object.keys(payloads));
  for (const name of events) {
    const input = { ...coordinates, ...payloads[name] };
    assert.deepEqual(controller.event(name, input), { submitted: false, reason: 'withheld' });
  }
  const pending = controller.grant();
  for (const name of events) {
    const input = { ...coordinates, ...payloads[name] };
    assert.deepEqual(controller.event(name, input), { submitted: false, reason: 'loading' });
  }
  scripts[0].onload();
  await pending;
  for (const name of events) {
    const input = { ...coordinates, ...payloads[name] };
    assert.deepEqual(controller.event(name, input), { submitted: true });
    input.content_id = 'content:changed';
    input.percent = 50;
    input.video = 'changed';
  }
  const native = commands(host).filter(item => item[0] === 'event');
  assert.deepEqual(native, events.map(name => ['event', name, {
    ...coordinates, ...payloads[name], send_to: configuration.measurementId,
    page_location: configuration.publicPageUrl, page_title: '', page_referrer: '',
  }]));
  assert.equal(controller.status().eventsSubmitted, 13);
  assert.ok(Object.isFrozen(controller) && Object.isFrozen(controller.status()) && Object.isFrozen(events));
  controller.withdraw();
  for (const name of events) {
    const input = { ...coordinates, ...payloads[name] };
    assert.deepEqual(controller.event(name, input), { submitted: false, reason: 'withdrawn' });
  }
  assert.deepEqual(commands(host).filter(item => item[0] === 'event'), native);
});

test('reading and video admit only their own required fields and exact public values', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  const pending = controller.grant();
  scripts[0].onload();
  await pending;

  const badInputs = [
    ['content_view', { percent: 25 }], ['cta_click', { video: youtubeVideo }],
    ['read_depth', {}], ['read_depth', { percent: 50, video: nativeVideo }],
    ['video_open', {}], ['video_open', { video: youtubeVideo, percent: 25 }],
    ['video_start', {}], ['video_start', { video: nativeVideo, percent: 25 }],
    ['video_progress', { percent: 50 }], ['video_progress', { video: nativeVideo }],
    ['video_complete', {}], ['video_complete', { video: nativeVideo, percent: 100 }],
  ];
  for (const [name, payload] of badInputs) {
    assert.throws(() => controller.event(name, { ...coordinates, ...payload }), code('analytics_shape'));
  }
  for (const percent of ['25', undefined, null, NaN, 0, 26, 25.5]) {
    assert.throws(() => controller.event('read_depth', { ...coordinates, percent }), code('analytics_coordinate'));
  }
  assert.throws(() => controller.event('video_progress', { ...coordinates, video: nativeVideo, percent: 100 }), code('analytics_coordinate'));
  for (const video of [null, 'ABCD', 'abcdefghij\n', `${youtubeVideo}\n`, 'abcdefghij/', nativeVideo,
    `https://www.youtube.com/watch?v=${youtubeVideo}`]) {
    assert.throws(() => controller.event('video_open', { ...coordinates, video }), code('analytics_coordinate'));
  }
  for (const video of [youtubeVideo, 'article:other#component-1', 'article:one#link-1',
    'article:one#component-0', 'article:one#component-01', `${nativeVideo}\n`,
    `${nativeVideo}?query=extra`, `${nativeVideo}${'1'.repeat(100)}`]) {
    assert.throws(() => controller.event('video_start', { ...coordinates, video }), code('analytics_coordinate'));
  }
  const accessor = { ...coordinates };
  Object.defineProperty(accessor, 'video', { get() { assert.fail('getter invoked'); }, enumerable: true });
  assert.throws(() => controller.event('video_open', accessor), code('analytics_shape'));
  assert.equal(controller.status().eventsSubmitted, 0);

  const namespacedVideo = `${coordinates.content_id}#component-gazette-notes-2`;
  for (const percent of [25, 50, 75, 100]) controller.event('read_depth', { ...coordinates, percent });
  controller.event('video_start', { ...coordinates, video: namespacedVideo });
  for (const percent of [25, 50, 75]) {
    controller.event('video_progress', { ...coordinates, percent, video: namespacedVideo });
  }
  controller.event('video_complete', { ...coordinates, video: namespacedVideo });

  const measured = commands(host).filter(([command]) => command === 'event');
  assert.deepEqual(measured.map(([, name, { percent, video }]) => [name, percent, video]), [
    ['read_depth', 25, undefined], ['read_depth', 50, undefined],
    ['read_depth', 75, undefined], ['read_depth', 100, undefined],
    ['video_start', undefined, namespacedVideo],
    ['video_progress', 25, namespacedVideo], ['video_progress', 50, namespacedVideo],
    ['video_progress', 75, namespacedVideo], ['video_complete', undefined, namespacedVideo],
  ]);
});

test('transport completion adds only Google callback controls to one consented dispatch', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  const payload = { ...coordinates, video: youtubeVideo };
  let callbacks = 0;
  const onProcessed = () => { callbacks++; };
  const transport = { onProcessed };
  assert.deepEqual(controller.event('video_open', payload, transport), { submitted: false, reason: 'withheld' });
  const pending = controller.grant();
  assert.deepEqual(controller.event('video_open', payload, transport), { submitted: false, reason: 'loading' });
  scripts[0].onload();
  await pending;

  for (const invalid of [{}, null, [], { onProcessed: 'string' }, { onProcessed, event_timeout: 1 }]) {
    assert.throws(() => controller.event('video_open', payload, invalid), code('analytics_shape'));
  }
  const accessor = {};
  Object.defineProperty(accessor, 'onProcessed', { get() { assert.fail('getter invoked'); }, enumerable: true });
  assert.throws(() => controller.event('video_open', payload, accessor), code('analytics_shape'));
  assert.throws(() => controller.event('video_open', { ...payload, onProcessed }), code('analytics_shape'));
  assert.equal(controller.status().eventsSubmitted, 0);

  assert.deepEqual(controller.event('video_open', payload), { submitted: true });
  assert.deepEqual(controller.event('video_open', payload, transport), { submitted: true });
  const native = commands(host).filter(([command]) => command === 'event');
  assert.deepEqual(native, [
    ['event', 'video_open', {
      ...payload, send_to: configuration.measurementId, page_location: configuration.publicPageUrl,
      page_title: '', page_referrer: '',
    }],
    ['event', 'video_open', {
      ...payload, send_to: configuration.measurementId, page_location: configuration.publicPageUrl,
      page_title: '', page_referrer: '', event_callback: onProcessed, event_timeout: 500,
    }],
  ]);
  assert.equal(controller.status().eventsSubmitted, 2);
  assert.equal(callbacks, 0);
  native[1][2].event_callback();
  assert.equal(callbacks, 1);

  controller.withdraw();
  assert.deepEqual(controller.event('video_open', payload, transport), { submitted: false, reason: 'withdrawn' });
  assert.deepEqual(commands(host).filter(([command]) => command === 'event'), native);
});

test('the public content ID leaves the campaign placement and sending domain intact', async () => {
  const { host, scripts } = browser();
  const campaign = { source: 'video', medium: 'social', name: 'summer', content: 'own-channel' };
  const pageFields = { page_location: configuration.publicPageUrl, page_referrer: 'https://search.example.org/',
    page_title: '', content_group: 'article', release: '2026-12-01-attribution' };
  const controller = createAnalytics({ ...configuration, campaign, referrerDomain: 'search.example.org',
    contentGroup: 'article', release: '2026-12-01-attribution' }, host);
  assert.deepEqual(commands(host), []);
  const pending = controller.grant();
  scripts[0].onload();
  await pending;
  const [, set, update, , config] = commands(host);
  assert.deepEqual(set, ['set', {
    ...pageFields, ignore_referrer: false, send_page_view: false,
    allow_google_signals: false, allow_ad_personalization_signals: false, cookie_domain: 'none',
    campaign_source: 'video', campaign_medium: 'social', campaign_name: 'summer', campaign_content: 'own-channel',
  }]);
  assert.equal(update[1], 'update');
  assert.equal(config[0], 'config');
  assert.equal(config[2].page_referrer, pageFields.page_referrer);
  controller.event('content_view', coordinates);
  const [, , sent] = commands(host).at(-1);
  assert.deepEqual(sent, { ...coordinates, ...pageFields, send_to: configuration.measurementId });
  assert.equal(Object.hasOwn(sent, 'content'), false);
  assert.throws(() => createAnalytics({ ...configuration, campaign: { ...campaign, source: 'name@example.test' } }, browser().host), code('analytics_campaign'));
});

test('intake starts use public origin keys and link opens accept only public domains', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  const pending = controller.grant();
  scripts[0].onload();
  await pending;
  const origin = { origin_site: 'site:other', origin_content_id: 'content:earlier', origin_button: 'services' };
  controller.event('intake_start', { ...coordinates, ...origin, placement: 'enquiry-email-secondary' });
  const sent = commands(host).at(-1)[2];
  for (const [key, value] of Object.entries(origin)) assert.equal(sent[key], value);
  assert.equal(sent.placement, 'enquiry-email-secondary');
  assert.throws(() => controller.event('content_view', { ...coordinates, ...origin }), code('analytics_shape'));
  assert.throws(() => controller.event('link_open', { site: coordinates.site, content_id: coordinates.content_id }), code('analytics_shape'));
  assert.throws(() => controller.event('intake_start', { ...coordinates, origin_button: 'someone@example.org' }), code('analytics_coordinate'));
  for (const destination of ['localhost', '127.0.0.1', 'company.internal', 'sub.example.org/path',
    'https://example.org/', 'example.org:8080', 'test.example.org\n', 'person@example.org']) {
    assert.throws(() => controller.event('link_open', { ...coordinates, destination_host: destination }), code('analytics_domain'));
    assert.throws(() => createAnalytics({ ...configuration, referrerDomain: destination }, browser().host), code('analytics_domain'));
  }
});

test('withdrawal suppresses future commands without claiming earlier provider effects were recalled', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  const pending = controller.grant();
  scripts[0].onload();
  await pending;
  controller.event('intake_start', coordinates);
  const native = commands(host);
  assert.deepEqual(controller.withdraw(), { consent: 'withdrawn', tag: 'loaded', eventsSubmitted: 1, mayHaveEffects: true });
  assert.equal(host['ga-disable-G-ABC123'], true);
  assert.deepEqual(controller.event('subscribe_start', coordinates), { submitted: false, reason: 'withdrawn' });
  assert.deepEqual(commands(host), native, 'withdrawal emits no advanced-consent denied ping or replay');
  await assert.rejects(controller.grant(), code('analytics_new_document_required'));
  assert.throws(() => createAnalytics(configuration, host), code('analytics_ownership'));
  assert.equal(scripts.length, 1);
});

test('withdrawal during a requested tag load keeps late completion disabled with zero config/events', async () => {
  const { host, scripts, timers } = browser();
  const controller = createAnalytics(configuration, host);
  const pending = controller.grant();
  const lateLoad = scripts[0].onload;
  const lateFailure = scripts[0].onerror;
  controller.event('content_view', coordinates);
  controller.withdraw();
  assert.equal((await pending).consent, 'withdrawn');
  lateLoad();
  lateFailure();
  assert.equal(host['ga-disable-G-ABC123'], true);
  assert.equal(timers.size, 0);
  assert.deepEqual(commands(host), []);
  await assert.rejects(controller.grant(), code('analytics_new_document_required'));
});

test('withdrawal before grant never loads and explicitly requires a fresh document', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  assert.equal(controller.withdraw().mayHaveEffects, false);
  await assert.rejects(controller.grant(), code('analytics_new_document_required'));
  assert.equal(scripts.length, 0);
});

test('tag errors/timeouts and environmental append failures refuse without automatic retries', async () => {
  for (const mode of ['error', 'timeout', 'append']) {
    const { host, scripts, timers } = browser();
    if (mode === 'append') host.document.head.appendChild = () => { throw new Error('blocked'); };
    const controller = createAnalytics(configuration, host);
    const pending = controller.grant();
    if (mode === 'error') scripts[0].onerror();
    if (mode === 'timeout') [...timers.values()][0].callback();
    await assert.rejects(pending, code('analytics_load'));
    assert.equal(controller.status().tag, 'failed');
    assert.equal(host['ga-disable-G-ABC123'], true);
    assert.equal(timers.size, 0);
    assert.deepEqual(controller.event('content_view', coordinates), { submitted: false, reason: 'failed' });
    await assert.rejects(controller.grant(), code('analytics_load'));
    assert.deepEqual(commands(host), []);
  }
});

test('invalid configuration and ambiguous Google ownership refuse before tag/timer effects', () => {
  for (const invalid of [null, {}, { ...configuration, email: 'private@example.test' },
    { ...configuration, measurementId: 'UA-123' }, { ...configuration, measurementId: 'G-ABC<script>' },
    { ...configuration, maxEvents: 0 }, { ...configuration, maxEvents: 1001 },
    { ...configuration, maxEvents: null }, { ...configuration, maxEvents: undefined },
    { ...configuration, loadTimeoutMs: null }, { ...configuration, loadTimeoutMs: 30001 }]) {
    const { host, scripts, timers } = browser();
    assert.throws(() => createAnalytics(invalid, host), AnalyticsError);
    assert.equal(scripts.length, 0);
    assert.equal(timers.size, 0);
  }
  for (const publicPageUrl of ['javascript:alert(1)', '/relative', 'https://user:pass@example.test/',
    'https://example.test/?email=private', 'https://example.test/#private', 'https://example.test/?',
    'https://example.test/a%0ab/', 'https://example.test/a\\b/', 'https://example.test', 'https://example.test/' + 'a'.repeat(1000)]) {
    assert.throws(() => createAnalytics({ ...configuration, publicPageUrl }, browser().host), code('analytics_page_url'));
  }
  for (const key of ['dataLayer', 'gtag', 'google_tag_manager', 'google_tag_data', 'gazetteAnalyticsData', 'ga-disable-G-ABC123']) {
    const { host, scripts } = browser();
    host[key] = [];
    assert.throws(() => createAnalytics(configuration, host), code('analytics_ownership'));
    assert.equal(scripts.length, 0);
  }
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  host.gtag = () => {};
  assert.throws(() => controller.grant(), code('analytics_ownership'));
  assert.equal(scripts.length, 0);
  const competing = browser();
  competing.host.document.querySelector = () => ({ src: 'https://www.googletagmanager.com/gtag/js?id=G-OTHER' });
  assert.throws(() => createAnalytics(configuration, competing.host), code('analytics_ownership'));
});

test('shape, accessors, email/form/free-form values and coordinate ceilings cannot enter events', () => {
  const controller = createAnalytics(configuration, browser().host);
  for (const name of ['page_view', 'form_submit', 'purchase', '', undefined]) {
    assert.throws(() => controller.event(name, coordinates), code('analytics_event'));
  }
  for (const input of [null, {}, { ...coordinates, email: 'private@example.test' },
    { ...coordinates, form: {} }, { ...coordinates, content: 'page:legacy' },
    { ...coordinates, content_id: 'someone@example.test' },
    { ...coordinates, content_id: 'content:https://example.test/' },
    { ...coordinates, site: 'person:one' }, { ...coordinates, journey: 'content:one' },
    { ...coordinates, button: 'Visible raw label' }, { ...coordinates, button: 'x'.repeat(65) },
    { ...coordinates, content_id: 'content:' + 'x'.repeat(128) }, { ...coordinates, content_id: 'content:line\nbreak' },
    { ...coordinates, content_id: 'content:one\n' }, { ...coordinates, button: 'read-more\n' },
    { ...coordinates, content_id: null }, { ...coordinates, button: undefined }]) {
    assert.throws(() => controller.event('content_view', input), AnalyticsError);
  }
  const accessor = { ...coordinates };
  Object.defineProperty(accessor, 'site', { get() { assert.fail('getter invoked'); }, enumerable: true });
  assert.throws(() => controller.event('content_view', accessor), code('analytics_shape'));
  const symbol = { ...coordinates, [Symbol('private')]: 'secret' };
  assert.throws(() => controller.event('content_view', symbol), code('analytics_shape'));
  assert.deepEqual(controller.event('content_view', { site: 'site:one', content_id: 'index:home' }), { submitted: false, reason: 'withheld' });
});

test('module event ceiling and changed layer ownership suppress additional commands', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics({ ...configuration, maxEvents: 1 }, host);
  const pending = controller.grant();
  scripts[0].onload();
  await pending;
  controller.event('cta_click', coordinates);
  assert.throws(() => controller.event('cta_click', coordinates), code('analytics_limit'));
  assert.equal(commands(host).filter(item => item[0] === 'event').length, 1);
  const unrelated = [];
  host.gazetteAnalyticsData = unrelated;
  assert.throws(() => controller.event('content_view', coordinates), code('analytics_ownership'));
  assert.equal(host['ga-disable-G-ABC123'], true);
  assert.deepEqual(unrelated, [], 'another layer is never adopted, cleared or overwritten');
  assert.equal(controller.status().consent, 'withdrawn');
});

test('withdrawal inside native command handling blocks subsequent startup commands too', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  const pending = controller.grant();
  const layer = host.gazetteAnalyticsData;
  layer.push = function (command) {
    Array.prototype.push.call(this, command);
    controller.withdraw();
  };
  scripts[0].onload();
  assert.equal((await pending).consent, 'withdrawn');
  assert.equal(host['ga-disable-G-ABC123'], true);
  assert.equal(commands(host).length, 1, 'no config/js/event is offered after withdrawal');
  assert.equal(commands(host)[0][0], 'consent');
  assert.deepEqual(controller.event('content_view', coordinates), { submitted: false, reason: 'withdrawn' });
});

test('a native dispatch failure is explicit, may have effects, and gates future calls', async () => {
  const { host, scripts } = browser();
  const controller = createAnalytics(configuration, host);
  const pending = controller.grant();
  scripts[0].onload();
  await pending;
  const layer = host.gazetteAnalyticsData;
  layer.push = function (command) {
    Array.prototype.push.call(this, command);
    throw new Error('native receiver failed after accepting command');
  };
  assert.throws(() => controller.event('cta_click', coordinates), code('analytics_transport'));
  assert.equal(commands(host).filter(item => item[0] === 'event').length, 1, 'the failed command may already have been accepted');
  assert.equal(controller.status().eventsSubmitted, 1);
  assert.equal(controller.status().mayHaveEffects, true);
  assert.equal(controller.status().consent, 'withdrawn');
  assert.equal(host['ga-disable-G-ABC123'], true);
  assert.deepEqual(controller.event('cta_click', coordinates), { submitted: false, reason: 'withdrawn' });
  await assert.rejects(controller.grant(), code('analytics_new_document_required'));
  assert.equal(commands(host).filter(item => item[0] === 'event').length, 1);
});

test('measurement spelling matches the native 64-character ASCII bound, without property qualification', async () => {
  const { host, scripts } = browser();
  const measurementId = `G-${'A'.repeat(62)}`;
  const controller = createAnalytics({ ...configuration, measurementId }, host);
  const pending = controller.grant();
  assert.equal(new URL(scripts[0].src).searchParams.get('id'), measurementId);
  scripts[0].onload();
  await pending;
  assert.equal(commands(host).find(item => item[0] === 'config')[1], measurementId);
  for (const invalid of [`G-${'A'.repeat(63)}`, 'G-A\n', 'G-A\r', 'G-A\u2028', 'G-Å', 'G-a', 'G-', ' G-A']) {
    assert.throws(() => createAnalytics({ ...configuration, measurementId: invalid }, browser().host), code('analytics_measurement_id'));
  }
});
