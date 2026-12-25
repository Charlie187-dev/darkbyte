/* DarkByte storefront — vanilla JS, no dependencies. */
(() => {
  'use strict';

  const REPO = 'Charlie187-dev/darkbyte';
  const REPO_URL = `https://github.com/${REPO}`;
  const CATALOG_URL = 'catalog.json';
  const CACHE_KEY = 'darkbyte.catalog.v1';
  const VISIT_COUNTER_URL = 'https://abacus.jasoncameron.dev/hit/charlie187-dev/darkbyte';
  const VISIT_READER_URL = 'https://abacus.jasoncameron.dev/get/charlie187-dev/darkbyte';
  const VISIT_CACHE_KEY = 'darkbyte.visits.v1';
  const VISIT_SESSION_KEY = 'darkbyte.visits.counted';

  const ANDROID_VERSIONS = {
    17: 'Android 4.2',
    18: 'Android 4.3',
    19: 'Android 4.4',
    20: 'Android 4.4W',
    21: 'Android 5.0',
    22: 'Android 5.1',
    23: 'Android 6.0',
    24: 'Android 7.0',
    25: 'Android 7.1',
    26: 'Android 8.0',
    27: 'Android 8.1',
    28: 'Android 9',
    29: 'Android 10',
    30: 'Android 11',
    31: 'Android 12',
    32: 'Android 12L',
    33: 'Android 13',
    34: 'Android 14',
    35: 'Android 15',
    36: 'Android 16',
  };

  const $ = (id) => document.getElementById(id);

  const el = {
    year: $('year'),
    repoLink: $('repo-link'),
    search: $('search-input'),
    chips: $('category-chips'),
    filters: $('filters'),
    featured: $('featured'),
    appsRoot: $('apps-root'),
    appCount: $('app-count'),
    heroMeta: $('hero-meta'),
    offlineBanner: $('offline-banner'),
    appDialog: $('app-dialog'),
    detailScroll: $('detail-scroll'),
    detailClose: $('detail-close'),
    detailDownload: $('detail-download'),
    detailKind: $('detail-kind'),
    detailSize: $('detail-size'),
    guideDialog: $('guide-dialog'),
    openGuide: $('open-guide'),
    guideClose: $('guide-close'),
    guideOk: $('guide-ok'),
    toast: $('toast'),
  };

  let catalog = null;
  let apps = [];
  let query = '';
  let category = 'All';
  let currentAppId = null;
  let toastTimer = 0;
  let downloadResetTimer = 0;
  let visitCount = null;
  let visitOffline = false;

  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
  const text = (value) => (value == null ? '' : String(value).trim());

  function slugify(value) {
    const base = text(value)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return base || 'app';
  }

  function hueFrom(value) {
    let hash = 0;
    for (const ch of text(value)) hash = (hash * 31 + ch.codePointAt(0)) % 360;
    return hash;
  }

  function initialsOf(name) {
    const words = text(name).split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    if (words.length === 1) return Array.from(words[0]).slice(0, 2).join('').toUpperCase();
    return (Array.from(words[0])[0] + Array.from(words[1])[0]).toUpperCase();
  }

  function safeUrl(value) {
    const raw = text(value);
    if (!raw) return '';
    try {
      const url = new URL(raw, window.location.href);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
    } catch {
      return '';
    }
  }

  function formatBytes(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`;
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
  }

  function formatDate(value) {
    const raw = text(value);
    if (!raw) return '';
    const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00` : raw);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
  }

  /* ---------- Visit counter (Abacus, public static-site counter) ---------- */

  function formatVisitCount(value) {
    const count = Number(value);
    if (!Number.isFinite(count) || count < 0) return '';
    return Math.floor(count).toLocaleString('en-US');
  }

  function visitPillHtml() {
    if (visitCount == null) return '';
    const label = visitCount === 1 ? 'visit' : 'visits';
    const title = visitOffline ? 'Last saved visit count — the counter is unreachable right now.' : 'Total visits to the DarkByte store.';
    return `<span class="hero-pill hero-pill-visits" id="visit-pill"${visitOffline ? ' data-offline="true"' : ''} title="${esc(title)}"><svg class="icon" aria-hidden="true"><use href="#i-eye"/></svg><strong>${esc(formatVisitCount(visitCount))}</strong> ${label}</span>`;
  }

  function updateVisitPill() {
    if (el.heroMeta.hidden) return;
    const existing = $('visit-pill');
    if (existing) {
      existing.outerHTML = visitPillHtml();
    } else if (visitCount != null) {
      el.heroMeta.insertAdjacentHTML('beforeend', visitPillHtml());
    }
  }

  function readCachedVisits() {
    try {
      const raw = localStorage.getItem(VISIT_CACHE_KEY);
      if (raw == null) return null;
      const count = Number(raw);
      return Number.isFinite(count) && count >= 0 ? Math.floor(count) : null;
    } catch {
      return null;
    }
  }

  async function loadVisits() {
    let counted = false;
    try {
      counted = sessionStorage.getItem(VISIT_SESSION_KEY) === '1';
    } catch {
      /* storage may be unavailable; treat as a new visit */
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(counted ? VISIT_READER_URL : VISIT_COUNTER_URL, { cache: 'no-store', signal: controller.signal });
      if (!res.ok) throw new Error(`Visit counter failed (HTTP ${res.status})`);
      const data = await res.json();
      const count = Number(data && data.value);
      if (!Number.isFinite(count) || count < 0) throw new Error('Visit counter returned an invalid count');
      visitCount = Math.floor(count);
      visitOffline = false;
      try {
        localStorage.setItem(VISIT_CACHE_KEY, String(visitCount));
        sessionStorage.setItem(VISIT_SESSION_KEY, '1');
      } catch {
        /* the pill still shows the fresh count */
      }
    } catch {
      const cached = readCachedVisits();
      if (cached != null) {
        visitCount = cached;
        visitOffline = true;
      }
    } finally {
      clearTimeout(timer);
    }
    updateVisitPill();
  }

  function androidShort(minSdk) {
    const api = Number(minSdk);
    if (!Number.isFinite(api) || api <= 0) return '';
    const name = ANDROID_VERSIONS[api];
    return name ? `${name.replace('Android ', '')}+` : `API ${api}+`;
  }

  function isFileEntry(app) {
    return text(app.kind).toLowerCase() === 'file' || (!text(app.apkUrl) && !!text(app.fileUrl));
  }

  function isUnsigned(app) {
    return text(app.signatureStatus).toLowerCase() === 'unsigned';
  }

  function downloadUrlOf(app) {
    return safeUrl(isFileEntry(app) ? app.fileUrl : app.apkUrl);
  }

  function sizeOf(app) {
    return isFileEntry(app) ? app.fileSize : app.apkSize;
  }

  function checksumOf(app) {
    return text(isFileEntry(app) ? app.fileSha256 : app.apkSha256);
  }

  function versionOf(app) {
    if (text(app.versionName)) return `v${text(app.versionName)}`;
    if (app.versionCode != null && text(app.versionCode) !== '') return `#${text(app.versionCode)}`;
    return '';
  }

  function fileExtOf(app) {
    const file = text(app.fileName) || text(app.fileUrl).split('/').pop() || '';
    const match = file.match(/\.([A-Za-z0-9]+)$/);
    return match ? match[1].toUpperCase() : 'FILE';
  }

  function subLineOf(app) {
    if (isFileEntry(app)) return text(app.developer) || text(app.fileName) || 'Downloadable file';
    return text(app.developer) || text(app.packageName) || 'Android app';
  }

  function iconHtml(app, extraClass = '') {
    const url = safeUrl(app.iconUrl);
    const hue = hueFrom(app.packageName || app.name || app.id);
    const initials = initialsOf(app.name);
    const inner = url
      ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async">`
      : esc(initials);
    return `<span class="app-icon${extraClass ? ` ${extraClass}` : ''}" style="--h: ${hue}" data-initials="${esc(initials)}" aria-hidden="true">${inner}</span>`;
  }

  function normalizeCatalog(raw) {
    const seen = new Set();
    const list = [];
    for (const item of raw.apps) {
      if (!item || typeof item !== 'object') continue;
      const name = text(item.name);
      if (!name) continue;
      const packageName = text(item.packageName);
      let id = slugify(text(item.id) || packageName || name);
      if (seen.has(id)) {
        let suffix = 2;
        while (seen.has(`${id}-${suffix}`)) suffix += 1;
        id = `${id}-${suffix}`;
      }
      seen.add(id);
      list.push({ ...item, id, name, packageName });
    }
    return {
      schema: Number(raw.schema) || 1,
      store: raw.store && typeof raw.store === 'object' ? raw.store : {},
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      apps: list,
    };
  }

  /* ---------- Loading & applying the catalog ---------- */

  async function loadCatalog({ silent = false } = {}) {
    if (!silent) {
      renderSkeletons();
      el.featured.innerHTML = '';
      el.filters.hidden = true;
      el.appCount.hidden = true;
      el.offlineBanner.hidden = true;
    }
    try {
      const res = await fetch(`${CATALOG_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`Catalog request failed (HTTP ${res.status})`);
      const data = await res.json();
      if (!data || !Array.isArray(data.apps)) throw new Error('Catalog is not valid');
      catalog = normalizeCatalog(data);
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(catalog));
      } catch {
        /* storage may be unavailable (private mode); the live catalog still works */
      }
      el.offlineBanner.hidden = true;
      applyCatalog();
    } catch (err) {
      let cached = null;
      try {
        cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      } catch {
        cached = null;
      }
      if (cached && Array.isArray(cached.apps)) {
        catalog = normalizeCatalog(cached);
        el.offlineBanner.textContent = 'Couldn’t reach the catalog. Showing the last saved copy.';
        el.offlineBanner.hidden = false;
        applyCatalog();
      } else if (catalog) {
        // A background refresh failed while a catalog is already on screen; keep it.
        el.offlineBanner.textContent = 'Couldn’t refresh the catalog. Showing the version already loaded.';
        el.offlineBanner.hidden = false;
      } else {
        renderLoadError();
      }
    }
  }

  function applyCatalog() {
    apps = catalog.apps;
    renderHeroMeta();

    const categories = [...new Set(apps.map((app) => text(app.category)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    if (category !== 'All' && !categories.includes(category)) category = 'All';
    renderChips(categories);
    renderFeatured();
    renderResults();
    syncFromHash();
  }

  function renderHeroMeta() {
    const pills = [];
    pills.push(`<span class="hero-pill"><strong>${apps.length}</strong> item${apps.length === 1 ? '' : 's'}</span>`);
    const updated = formatDate(catalog.updatedAt);
    if (updated) pills.push(`<span class="hero-pill">Updated ${esc(updated)}</span>`);
    pills.push('<span class="hero-pill">No account needed</span>');
    pills.push(visitPillHtml());
    el.heroMeta.innerHTML = pills.join('');
    el.heroMeta.hidden = false;
  }

  function renderSkeletons() {
    el.appsRoot.innerHTML = `
      <div class="app-grid" aria-hidden="true">
        <div class="skel skel-card"></div>
        <div class="skel skel-card"></div>
        <div class="skel skel-card"></div>
        <div class="skel skel-card"></div>
        <div class="skel skel-card"></div>
        <div class="skel skel-card"></div>
      </div>`;
  }

  function renderLoadError() {
    el.appCount.hidden = true;
    el.filters.hidden = true;
    el.featured.innerHTML = '';
    el.appsRoot.innerHTML = `
      <div class="empty-state">
        <img src="assets/logo.svg" alt="" width="56" height="56">
        <h3>Couldn’t load the shelf.</h3>
        <p>Check your connection and try again.</p>
        <button class="btn btn-ghost btn-sm" type="button" data-retry>Try again</button>
      </div>`;
  }

  /* ---------- Catalog UI ---------- */

  function renderChips(categories) {
    if (!categories.length) {
      el.filters.hidden = true;
      el.chips.innerHTML = '';
      return;
    }
    el.chips.innerHTML = ['All', ...categories]
      .map((name) => `<button class="chip" type="button" data-category="${esc(name)}" aria-pressed="${name === category ? 'true' : 'false'}">${esc(name)}</button>`)
      .join('');
    el.filters.hidden = false;
  }

  function updateChipState() {
    for (const chip of el.chips.querySelectorAll('.chip')) {
      chip.setAttribute('aria-pressed', chip.dataset.category === category ? 'true' : 'false');
    }
  }

  function matchesQuery(app) {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    const haystack = [app.name, app.packageName, app.developer, app.category, app.description, app.fileName, app.releaseNotes]
      .map(text)
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  }

  function filteredApps() {
    return apps.filter((app) => {
      const categoryOk = category === 'All' || text(app.category) === category;
      return categoryOk && matchesQuery(app);
    });
  }

  function cardHtml(app) {
    const fileEntry = isFileEntry(app);
    const meta = fileEntry
      ? [fileExtOf(app), formatBytes(sizeOf(app))]
      : [versionOf(app), formatBytes(sizeOf(app))];
    return `
      <a class="app-card" href="#app/${encodeURIComponent(app.id)}">
        ${iconHtml(app)}
        <span class="app-card-body">
          <span class="app-name">${esc(app.name)}</span>
          <span class="app-sub">${esc(subLineOf(app))}</span>
          <span class="app-meta">
            ${app.category ? `<span class="tag">${esc(text(app.category))}</span>` : ''}
            ${isUnsigned(app) ? '<span class="tag tag-warn">Unsigned</span>' : ''}
            ${meta.filter(Boolean).length ? `<span>${esc(meta.filter(Boolean).join(' · '))}</span>` : ''}
          </span>
        </span>
        <svg class="icon app-chevron" aria-hidden="true"><use href="#i-chevron"/></svg>
      </a>`;
  }

  function renderFeatured() {
    const canShow = apps.length && category === 'All' && !query.trim();
    const app = canShow ? apps.find((item) => item.featured === true) : null;
    if (!app) {
      el.featured.innerHTML = '';
      return;
    }
    const meta = [isFileEntry(app) ? fileExtOf(app) : versionOf(app), formatBytes(sizeOf(app)), text(app.category)]
      .filter(Boolean)
      .join(' · ');
    el.featured.innerHTML = `
      <a class="featured-card" href="#app/${encodeURIComponent(app.id)}">
        <div class="featured-main">
          ${iconHtml(app, 'app-icon-lg')}
          <div class="featured-copy">
            <span class="eyebrow">Featured${app.category ? ` · ${esc(text(app.category))}` : ''}</span>
            <h3>${esc(app.name)}</h3>
            <p>${esc(text(app.description) || text(app.packageName) || 'Fresh on the shelf.')}</p>
            ${meta ? `<span class="featured-meta">${esc(meta)}</span>` : ''}
          </div>
        </div>
        <span class="btn btn-primary btn-sm featured-cta">View app <svg class="icon icon-sm" aria-hidden="true"><use href="#i-chevron"/></svg></span>
      </a>`;
  }

  function emptyCatalogHtml() {
    return `
      <div class="empty-state">
        <img src="assets/logo.svg" alt="" width="56" height="56">
        <h3>Nothing on the shelf yet.</h3>
        <p>Fresh APKs and files will appear here as soon as they’re published. Check back soon.</p>
      </div>`;
  }

  function noMatchesHtml() {
    const term = query.trim();
    const detail = term
      ? `Nothing matches “${esc(term)}”${category !== 'All' ? ` in ${esc(category)}` : ''}.`
      : `Nothing in ${esc(category)} yet.`;
    return `
      <div class="empty-state">
        <h3>No apps found</h3>
        <p>${detail} Try a different name or clear the filters.</p>
        <button class="btn btn-ghost btn-sm" type="button" data-reset-filters>Clear filters</button>
      </div>`;
  }

  function renderResults() {
    if (!apps.length) {
      el.appCount.hidden = true;
      el.appsRoot.innerHTML = emptyCatalogHtml();
      return;
    }
    const results = filteredApps();
    const active = category !== 'All' || query.trim().length > 0;
    el.appCount.hidden = false;
    el.appCount.textContent = active ? `${results.length} of ${apps.length}` : `${apps.length} item${apps.length === 1 ? '' : 's'}`;
    el.appsRoot.innerHTML = results.length
      ? `<div class="app-grid">${results.map(cardHtml).join('')}</div>`
      : noMatchesHtml();
  }

  function resetFilters() {
    query = '';
    category = 'All';
    el.search.value = '';
    updateChipState();
    renderFeatured();
    renderResults();
    el.search.focus();
  }

  /* ---------- App details ---------- */

  function metaItem(label, value) {
    return `<div class="meta-item"><span class="meta-label">${esc(label)}</span><span class="meta-value">${esc(value || '—')}</span></div>`;
  }

  function detailHtml(app) {
    const fileEntry = isFileEntry(app);
    const version = versionOf(app);
    const shots = (Array.isArray(app.screenshots) ? app.screenshots : [])
      .map((shot) => safeUrl(shot))
      .filter(Boolean);
    const packages = Array.isArray(app.packages) ? app.packages.map(safeUrl).filter(Boolean) : [];
    const tags = [
      app.category ? `<span class="tag">${esc(text(app.category))}</span>` : '',
      app.featured === true ? '<span class="tag">Featured</span>' : '',
      isUnsigned(app) ? '<span class="tag tag-warn">Unsigned</span>' : '',
    ].join('');
    const releaseNotes = text(app.releaseNotes);
    const licenseKey = text(app.key) || text(app.licenseKey);
    const sha = checksumOf(app);
    const subPath = fileEntry ? text(app.fileName) : text(app.packageName);
    const metaBlocks = fileEntry
      ? [
          metaItem('Type', `${fileExtOf(app)} file`),
          metaItem('Size', formatBytes(sizeOf(app))),
          metaItem('Updated', formatDate(app.updatedAt || app.publishedAt)),
        ].join('')
      : [
          metaItem('Version', version),
          metaItem('Size', formatBytes(sizeOf(app))),
          metaItem('Android', androidShort(app.minSdk)),
          metaItem('Updated', formatDate(app.updatedAt || app.publishedAt)),
        ].join('');
    const notesHeading = fileEntry ? 'Release notes' : `What’s new${app.versionName ? ` in ${esc(text(app.versionName))}` : ''}`;
    const howToBlock = fileEntry
      ? `
      <section class="detail-section">
        <h3>How to use this file</h3>
        <ol class="mini-steps">
          <li><span>Tap <strong>Download file</strong> and save it to your device’s Downloads folder.</span></li>
          <li><span>Open it with the app or tool that expects this file — it is <strong>not an installable APK</strong>.</span></li>
          <li><span>Keep the original filename if the tool needs an exact name, and check the SHA-256 below.</span></li>
        </ol>
      </section>`
      : `
      <section class="detail-section">
        <h3>How to install</h3>
        <ol class="mini-steps">
          <li><span>Tap <strong>Download APK</strong>. If you’re in an in-app browser, open this page in Chrome first.</span></li>
          <li><span>Open the downloaded file from your notifications or <strong>Files → Downloads</strong>.</span></li>
          <li><span>If Android asks, allow installs from your browser, then tap <strong>Install</strong>.</span></li>
          <li><span>Updating? Install the new APK over the old one — same signing key keeps your data.</span></li>
        </ol>
      </section>`;

    return `
      <header class="detail-head">
        ${iconHtml(app, 'app-icon-lg')}
        <div class="detail-title">
          <div class="detail-tags">${tags}</div>
          <h2 id="detail-name">${esc(app.name)}</h2>
          ${text(app.developer) ? `<p class="detail-dev">${esc(text(app.developer))}</p>` : ''}
          ${subPath ? `<p class="detail-pkg">${esc(subPath)}</p>` : ''}
        </div>
      </header>

      ${isUnsigned(app) ? `
      <div class="banner detail-warning" role="note">
        <strong>Unsigned APK.</strong> Its signature did not verify, so Android may refuse to install it. It is shared as-is — download and use at your own risk.
      </div>` : ''}

      <div class="detail-meta">
        ${metaBlocks}
      </div>

      ${licenseKey ? `
      <section class="detail-section key-section">
        <h3>Key</h3>
        <div class="checksum-row key-row">
          <code class="key-value">${esc(licenseKey)}</code>
          <button class="copy-btn" type="button" data-copy="${esc(licenseKey)}" data-copy-kind="key" aria-label="Copy key">
            <svg class="icon icon-copy" aria-hidden="true"><use href="#i-copy"/></svg>
            <svg class="icon icon-check" aria-hidden="true"><use href="#i-check"/></svg>
            <span class="copy-label">Copy</span>
          </button>
        </div>
        <p class="key-hint">Enter this key in the app when it asks for one.</p>
      </section>` : ''}

      <section class="detail-section">
        <h3>${fileEntry ? 'About this file' : 'About this app'}</h3>
        <p class="detail-desc">${esc(text(app.description) || 'No description provided.')}</p>
      </section>

      ${releaseNotes ? `
      <section class="detail-section">
        <h3>${notesHeading}</h3>
        <p class="detail-desc">${esc(releaseNotes)}</p>
      </section>` : ''}

      ${shots.length ? `
      <section class="detail-section" data-shots>
        <h3>Screenshots</h3>
        <div class="shots-row">
          ${shots.map((src) => `<img class="shot" src="${esc(src)}" alt="${esc(app.name)} screenshot" loading="lazy" decoding="async">`).join('')}
        </div>
      </section>` : ''}

      ${howToBlock}

      ${sha ? `
      <section class="detail-section">
        <h3>SHA-256 checksum</h3>
        <div class="checksum-row">
          <code>${esc(sha)}</code>
          <button class="copy-btn" type="button" data-copy="${esc(sha)}" aria-label="Copy SHA-256 checksum">
            <svg class="icon icon-copy" aria-hidden="true"><use href="#i-copy"/></svg>
            <svg class="icon icon-check" aria-hidden="true"><use href="#i-check"/></svg>
            <span class="copy-label">Copy</span>
          </button>
        </div>
      </section>` : ''}

      ${packages.length ? `
      <section class="detail-section">
        <h3>Additional downloads</h3>
        <ul class="mini-steps">
          ${packages.map((src) => `<li><span><a href="${esc(src)}" target="_blank" rel="noopener noreferrer">Download split / companion APK</a></span></li>`).join('')}
        </ul>
      </section>` : ''}
    `;
  }

  function renderDetail(app) {
    const fileEntry = isFileEntry(app);
    currentAppId = app.id;
    el.detailScroll.innerHTML = detailHtml(app);
    el.detailSize.textContent = formatBytes(sizeOf(app)) || (fileEntry ? 'File' : 'APK file');
    if (el.detailKind) el.detailKind.textContent = fileEntry ? 'FILE' : 'APK';

    const defaultLabel = fileEntry ? 'Download file' : 'Download APK';
    el.detailDownload.dataset.label = defaultLabel;
    const url = downloadUrlOf(app);
    if (url) {
      el.detailDownload.href = url;
      el.detailDownload.removeAttribute('aria-disabled');
      el.detailDownload.removeAttribute('tabindex');
      el.detailDownload.querySelector('span').textContent = defaultLabel;
    } else {
      el.detailDownload.removeAttribute('href');
      el.detailDownload.setAttribute('aria-disabled', 'true');
      el.detailDownload.setAttribute('tabindex', '-1');
      el.detailDownload.querySelector('span').textContent = 'Download unavailable';
    }
  }

  function showApp(app) {
    if (el.appDialog.open && currentAppId === app.id) return;
    renderDetail(app);
    if (!el.appDialog.open) el.appDialog.showModal();
    el.detailScroll.scrollTop = 0;
  }

  function syncFromHash() {
    if (!catalog) return;
    const match = location.hash.match(/^#app\/(.+)$/);
    if (!match) {
      if (el.appDialog.open) el.appDialog.close();
      return;
    }
    let id = match[1];
    try {
      id = decodeURIComponent(id);
    } catch {
      /* keep the raw id */
    }
    const app = apps.find((item) => item.id === id);
    if (app) {
      showApp(app);
      return;
    }
    if (el.appDialog.open) el.appDialog.close();
    history.replaceState(null, '', location.pathname + location.search);
  }

  /* ---------- Toast & clipboard ---------- */

  function resetToastHost() {
    if (el.toast.parentElement !== document.body) document.body.appendChild(el.toast);
  }

  function showToast(message) {
    const host = el.appDialog.open ? el.appDialog : el.guideDialog.open ? el.guideDialog : document.body;
    if (el.toast.parentElement !== host) host.appendChild(el.toast);
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.classList.remove('show');
      window.setTimeout(resetToastHost, 220);
    }, 2400);
  }

  async function copyText(value) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {
      /* fall through to the execCommand path */
    }
    try {
      const area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }

  /* ---------- Events ---------- */

  function bindEvents() {
    el.year.textContent = String(new Date().getFullYear());
    el.repoLink.href = REPO_URL;

    el.search.addEventListener('input', () => {
      query = el.search.value;
      renderFeatured();
      renderResults();
    });

    el.search.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && el.search.value) {
        event.preventDefault();
        query = '';
        el.search.value = '';
        renderFeatured();
        renderResults();
      }
    });

    el.chips.addEventListener('click', (event) => {
      const chip = event.target.closest('.chip');
      if (!chip) return;
      category = chip.dataset.category || 'All';
      updateChipState();
      renderFeatured();
      renderResults();
    });

    el.appsRoot.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest('[data-reset-filters]')) {
        resetFilters();
        return;
      }
      if (target.closest('[data-retry]')) loadCatalog();
    });

    el.openGuide.addEventListener('click', () => el.guideDialog.showModal());
    el.guideClose.addEventListener('click', () => el.guideDialog.close());
    el.guideOk.addEventListener('click', () => el.guideDialog.close());
    el.guideDialog.addEventListener('click', (event) => {
      if (event.target === el.guideDialog) el.guideDialog.close();
    });
    el.guideDialog.addEventListener('close', resetToastHost);

    el.detailClose.addEventListener('click', () => el.appDialog.close());
    el.appDialog.addEventListener('click', (event) => {
      if (event.target === el.appDialog) el.appDialog.close();
    });
    el.appDialog.addEventListener('close', () => {
      currentAppId = null;
      clearTimeout(downloadResetTimer);
      resetToastHost();
      if (location.hash.startsWith('#app/')) {
        history.replaceState(null, '', location.pathname + location.search);
      }
    });

    el.detailDownload.addEventListener('click', (event) => {
      if (el.detailDownload.getAttribute('aria-disabled') === 'true') {
        event.preventDefault();
        return;
      }
      const label = el.detailDownload.querySelector('span');
      if (!label) return;
      label.textContent = 'Starting download…';
      clearTimeout(downloadResetTimer);
      downloadResetTimer = setTimeout(() => {
        if (el.detailDownload.getAttribute('aria-disabled') !== 'true') {
          label.textContent = el.detailDownload.dataset.label || 'Download APK';
        }
      }, 2200);
    });

    el.detailScroll.addEventListener('click', async (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target ? target.closest('.copy-btn') : null;
      if (!button) return;
      const value = button.dataset.copy || '';
      const ok = await copyText(value);
      if (!button.isConnected) return;
      button.classList.toggle('copied', ok);
      const label = button.querySelector('.copy-label');
      if (label) label.textContent = ok ? 'Copied' : 'Failed';
      const isKey = button.dataset.copyKind === 'key';
      showToast(
        ok
          ? isKey ? 'Key copied to clipboard.' : 'SHA-256 copied to clipboard.'
          : isKey ? 'Copy failed — select the key manually.' : 'Copy failed — select the hash manually.'
      );
      window.setTimeout(() => {
        if (!button.isConnected) return;
        button.classList.remove('copied');
        if (label) label.textContent = 'Copy';
      }, 1800);
    });

    window.addEventListener('hashchange', syncFromHash);

    document.addEventListener('keydown', (event) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (el.appDialog.open || el.guideDialog.open) return;
      event.preventDefault();
      el.search.focus();
      el.search.select();
    });

    // Broken icons fall back to initials; broken screenshots disappear.
    document.addEventListener(
      'error',
      (event) => {
        const image = event.target;
        if (!(image instanceof HTMLImageElement)) return;
        const icon = image.closest('.app-icon');
        if (icon) {
          icon.textContent = icon.dataset.initials || '?';
          return;
        }
        if (image.classList.contains('shot')) {
          image.hidden = true;
          const section = image.closest('[data-shots]');
          const row = image.closest('.shots-row');
          if (section && row && !row.querySelector('img:not([hidden])')) section.hidden = true;
        }
      },
      true,
    );

    window.addEventListener('online', () => {
      showToast('Back online — refreshing the shelf.');
      loadCatalog({ silent: true });
    });

    window.addEventListener('offline', () => {
      if (!catalog) return;
      el.offlineBanner.textContent = 'You’re offline. Showing the last saved catalog.';
      el.offlineBanner.hidden = false;
    });
  }

  function init() {
    bindEvents();
    loadCatalog();
    loadVisits();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
