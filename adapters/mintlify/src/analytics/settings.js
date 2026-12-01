settings => {
  const { publicBase, noticeUrl, measurement } = settings;
  const base = new URL(publicBase);
  if (location.origin !== base.origin || !location.pathname.startsWith(base.pathname)
      || document.querySelector('.gazette-docs-analytics')) return;
  const choiceKey = 'gazette-docs-analytics-v1';
  const disabled = 'ga-disable-' + measurement;
  const tagsDenied = {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: 'denied',
  };
  let lastPage;
  let started = false;

  function readChoice() {
    try {
      return localStorage.getItem(choiceKey);
    } catch {
      return null;
    }
  }

  const layerName = 'gazetteDocsAnalyticsLayer';
  let ready = false;
  let withdrawn = false;

  function command() {
    window[layerName].push(arguments);
  }

  function pageOptions() {
    return {
      page_location: location.origin + location.pathname,
      page_title: '',
      page_referrer: '',
      ignore_referrer: true,
      send_page_view: false,
    };
  }

  function pageView() {
    if (!ready || window[disabled] || readChoice() !== 'allowed') return;
    const fields = pageOptions();
    if (fields.page_location === lastPage) return;
    lastPage = fields.page_location;
    command('set', fields);
    command('config', measurement, { ...fields, update: true });
    command('event', 'page_view', { ...fields, send_to: measurement });
  }

  function allow() {
    if (withdrawn) { location.reload(); return; }
    if (started) return;
    started = true;
    window[disabled] = false;
    window[layerName] = [];
    const script = document.createElement('script');
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(measurement) + '&l=' + layerName;
    script.addEventListener('load', () => {
      if (window[disabled] || readChoice() !== 'allowed') return;
      command('consent', 'default', tagsDenied);
      command('set', { ...pageOptions(), cookie_domain: 'none' });
      command('consent', 'update', { analytics_storage: 'granted' });
      command('js', new Date());
      command('config', measurement, {
        ...pageOptions(),
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      });
      ready = true;
      pageView();
    }, { once: true });
    document.head.append(script);
  }

  function turnOff() {
    window[disabled] = true;
    if (started) withdrawn = true;
    for (const name of ['_ga', '_ga_' + measurement.slice(2)]) {
      const expired = name + '=; Max-Age=0; Path=/';
      document.cookie = expired;
      document.cookie = expired + '; Domain=' + location.hostname;
    }
  }

  function refreshChoice() {
    if (readChoice() === 'allowed') allow();
    else turnOff();
  }

  const dialog = document.createElement('dialog');
  dialog.className = 'gazette-docs-analytics';
  dialog.setAttribute('aria-labelledby', 'gazette-docs-analytics-title');
  const title = document.createElement('h2');
  title.id = 'gazette-docs-analytics-title';
  title.textContent = 'Analytics settings';
  const description = document.createElement('p');
  description.textContent = measurement
    ? 'May we use Google Analytics to see which documentation pages you read? Your choice applies to this site.'
    : 'Google Analytics is off on this documentation site.';
  const notice = document.createElement('a');
  notice.href = noticeUrl;
  notice.textContent = 'Privacy notice';
  const feedback = document.createElement('p');
  feedback.setAttribute('role', 'status');
  const buttons = document.createElement('div');
  function button(label, action) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('click', action);
    return element;
  }

  function choose(allowed) {
    if (!allowed) turnOff();
    try {
      localStorage.setItem(choiceKey, allowed ? 'allowed' : 'off');
      refreshChoice();
      dialog.close();
    } catch {
      turnOff();
      if (!allowed) {
        try { localStorage.removeItem(choiceKey); } catch { /* The browser blocks storage changes. */ }
      }
      feedback.textContent = 'This browser could not save your choice. Analytics is off for this page. Clear this site’s data in your browser to remove an earlier choice.';
    }
  }

  if (measurement) {
    buttons.append(
      button('Allow analytics', () => choose(true)),
      button('Keep analytics off', () => choose(false)),
    );
  }
  buttons.append(button('Close', () => dialog.close()));
  dialog.append(title, description, notice, feedback, buttons);
  document.body.append(dialog);

  const trigger = button('Change analytics settings', () => {
    feedback.textContent = measurement
      ? (!window[disabled] && readChoice() === 'allowed' ? 'Analytics is on.' : 'Analytics is off.')
      : '';
    dialog.showModal();
  });
  trigger.className = 'gazette-docs-analytics-trigger';

  const noticeAddress = new URL(noticeUrl);
  const noticePath = noticeAddress.pathname.replace(/\/$/, '');

  function pageReady() {
    const footer = document.querySelector('#footer') || document.querySelector('footer');
    if (footer) {
      // Mintlify normalizes footer URLs and drops the notice fragment.
      for (const link of footer.querySelectorAll('a[href]')) {
        if (link.textContent.trim() !== 'Analytics settings') continue;
        const address = new URL(link.href);
        if (address.origin === noticeAddress.origin && address.pathname.replace(/\/$/, '') === noticePath) {
          link.href = noticeUrl;
        }
      }
      if (!footer.contains(trigger)) footer.append(trigger);
    }
    pageView();
  }

  pageReady();
  window.addEventListener('mintlify:navigate', pageReady);
  if (measurement) {
    refreshChoice();
    window.addEventListener('pageshow', refreshChoice);
    window.addEventListener('storage', (event) => {
      if (event.key === choiceKey || event.key === null) refreshChoice();
    });
  }
}
