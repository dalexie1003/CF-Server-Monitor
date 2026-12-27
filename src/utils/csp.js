const TURNSTILE_DOMAIN = 'https://challenges.cloudflare.com';
const INSIGHTS_DOMAIN = 'https://static.cloudflareinsights.com';
const FONTS_API_DOMAIN = 'https://fonts.googleapis.com';
const FONTS_STATIC_DOMAIN = 'https://fonts.gstatic.com';
const RAW_GITHUB_DOMAIN = 'https://raw.githubusercontent.com';
const DEFAULT_CONNECT_DOMAINS = [
  'https://api.github.com',
  'https://api.iconify.design',
  'https://api.unisvg.com',
  'https://api.simplesvg.com',
  'https://api.frankfurter.app',
  'https://api.frankfurter.dev',
  'https://open.er-api.com',
  'https://api.ip.sb',
  'https://ipwho.is',
  'https://api.ipapi.is',
  'https://ipapi.co',
  'https://api.vore.top'
];

const CSP_META_TAG_RE_GLOBAL = /<meta\b(?=[^>]*http-equiv=["']Content-Security-Policy["'])[^>]*>\s*/gi;
const API_BASE_META_TAG_RE = /<meta\b(?=[^>]*\bname=["']apiBase["'])[^>]*>/i;

export function stripCspMeta(html) {
  return html.replace(CSP_META_TAG_RE_GLOBAL, '');
}

function uniqueSources(sources) {
  return [...new Set(sources.filter(Boolean))];
}

function buildDirective(name, sources) {
  return `${name} ${uniqueSources(sources).join(' ')}`;
}

export function normalizeCspOrigin(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || /[\s;"']/.test(raw)) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return '';
    if (url.username || url.password || url.search || url.hash) return '';
    if (url.pathname && url.pathname !== '/') return '';
    return url.origin;
  } catch (_) {
    return '';
  }
}

export function parseCspOrigins(value) {
  if (typeof value !== 'string') return [];
  return [...new Set(value
    .split(',')
    .map(normalizeCspOrigin)
    .filter(Boolean))];
}

export function buildApiDomainsWithWs(rawApiDomains) {
  const domains = [];
  for (const domain of [...new Set(rawApiDomains)]) {
    domains.push(domain);
    if (domain.startsWith('https://')) {
      domains.push(domain.replace('https://', 'wss://'));
    }
  }
  return domains;
}

export function buildCspHeader({ staticDomains = [], apiDomains = [] } = {}) {
  const imgSources = ["'self'", TURNSTILE_DOMAIN, RAW_GITHUB_DOMAIN, ...staticDomains, 'data:'];
  return [
    buildDirective('default-src', ["'self'"]),
    buildDirective('script-src', ["'self'", "'unsafe-inline'", TURNSTILE_DOMAIN, INSIGHTS_DOMAIN, ...staticDomains]),
    buildDirective('style-src', ["'self'", "'unsafe-inline'", TURNSTILE_DOMAIN, FONTS_API_DOMAIN, ...staticDomains]),
    buildDirective('img-src', imgSources),
    buildDirective('media-src', imgSources),
    buildDirective('font-src', ["'self'", TURNSTILE_DOMAIN, FONTS_STATIC_DOMAIN, ...staticDomains]),
    buildDirective('connect-src', ["'self'", TURNSTILE_DOMAIN, INSIGHTS_DOMAIN, RAW_GITHUB_DOMAIN, ...DEFAULT_CONNECT_DOMAINS, ...apiDomains]),
    buildDirective('frame-src', [TURNSTILE_DOMAIN]),
    buildDirective('frame-ancestors', ["'none'"]),
    buildDirective('form-action', ["'self'"]),
    buildDirective('object-src', ["'none'"]),
    buildDirective('base-uri', ["'self'"])
  ].join(';');
}

export function injectTitle(html, title) {
  if (typeof title !== 'string' || !title) return html;
  return html.replace(/<title>.*?<\/title>/, `<title>${String(title).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')}</title>`);
}

export function injectApiBase(html, apiBases) {
  if (!apiBases || apiBases.length === 0) return html;
  const content = Array.isArray(apiBases) ? apiBases.join(',') : String(apiBases);
  const meta = `<meta name="apiBase" content="${content.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`;
  if (API_BASE_META_TAG_RE.test(html)) {
    return html.replace(API_BASE_META_TAG_RE, meta);
  }
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${meta}\n</head>`);
  }
  return `${meta}\n${html}`;
}

export function isVideoMediaUrl(url) {
  if (typeof url !== 'string') return false;
  const path = url.trim().split(/[?#]/, 1)[0].replace(/^https?:\/\/[^/]*/i, '');
  return /\.(mp4|webm)$/i.test(path);
}

const RASTER_DATA_URL = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;

function sanitizeWallpaperUrl(value, allowInline = false) {
  // 浏览器会把反斜杠当成路径分隔符，不能让 /\host 绕过对 //host 的限制。
  if (typeof value !== 'string' || /[\\\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) return '';
  const url = value.trim();
  if (allowInline && RASTER_DATA_URL.test(url)) return url;
  if (url.startsWith('/')) return url.startsWith('//') ? '' : url;
  if (!/^https?:\/\/[^/\s]/i.test(url)) return '';
  try {
    new URL(url);
    return url;
  } catch {
    return '';
  }
}

export function parseWallpaperUrlList(raw, allowInline = false) {
  const entries = Array.isArray(raw) ? raw : [raw];
  return entries
    .flatMap(value => typeof value === 'string' ? value.split(/[\r\n]+/) : [])
    .flatMap(line => /^\s*data:/i.test(line) ? [line] : line.split(','))
    .map(value => sanitizeWallpaperUrl(value, allowInline))
    .filter(Boolean);
}

export function escapeHtml(str) {
  return (typeof str === 'string' ? str : '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildImagePreload(url, media = '') {
  const mediaAttr = media ? ` media="${media}"` : '';
  return `<link rel="preload" as="image" fetchpriority="high" href="${escapeHtml(url)}"${mediaAttr}>`;
}

export function buildWallpaperPreloadTags(options = {}) {
  try {
    return renderWallpaperPreloads(options);
  } catch {
    // 资源提示是可选优化，第三方主题配置异常时仍要能打开首页和后台。
    return '';
  }
}

function renderWallpaperPreloads({ customBg, customBgMobile, themeOptions, cspStatic }) {
  const desktopUrls = parseWallpaperUrlList(themeOptions?.bg_desktop_urls, true);
  const mobileUrls = parseWallpaperUrlList(themeOptions?.bg_mobile_urls, true);
  const poster = sanitizeWallpaperUrl(themeOptions?.bg_poster_url, true);
  const desktopFallback = sanitizeWallpaperUrl(customBg, true);
  const mobileFallback = sanitizeWallpaperUrl(customBgMobile, true);

  // 轮播和备用壁纸只预连接，首屏图片才触发预加载。
  const origins = new Set(parseCspOrigins(cspStatic));
  for (const url of [...desktopUrls, ...mobileUrls, poster, desktopFallback, mobileFallback]) {
    if (/^https:\/\//i.test(url)) origins.add(new URL(url).origin);
  }

  const tags = [];
  for (const origin of origins) {
    const href = escapeHtml(origin);
    tags.push(`<link rel="preconnect" href="${href}" crossorigin>`);
    tags.push(`<link rel="dns-prefetch" href="${href}">`);
  }

  // 内嵌图仍占据首屏位置，但无需发起网络请求。
  const disableVideo = themeOptions?.mobile_disable_video_bg;
  const skipVideos = disableVideo === true || disableVideo === 1 ||
    (typeof disableVideo === 'string' && /^(true|1)$/i.test(disableVideo.trim()));
  const desktop = desktopUrls[0] || desktopFallback;
  const mobile = skipVideos
    ? [...mobileUrls, mobileFallback, ...desktopUrls, desktopFallback, poster].find(url => url && !isVideoMediaUrl(url))
    : mobileUrls[0] || mobileFallback || desktop;
  const preloadImage = url => {
    const image = isVideoMediaUrl(url) ? poster : url;
    return image && !isVideoMediaUrl(image) && !/^data:/i.test(image) ? image : '';
  };
  const desktopImage = preloadImage(desktop);
  const mobileImage = preloadImage(mobile);
  if (desktopImage && mobileImage && desktopImage !== mobileImage) {
    tags.push(buildImagePreload(desktopImage, '(min-width: 768px)'));
    tags.push(buildImagePreload(mobileImage, '(max-width: 767px)'));
  } else if (desktopImage || mobileImage) {
    tags.push(buildImagePreload(desktopImage || mobileImage));
  }

  return tags.join('\n');
}

function safeBackgroundUrl(value) {
  if (typeof value !== 'string' || /[<>"']/.test(value)) return '';
  return sanitizeWallpaperUrl(value, true);
}

function buildBodyBackgroundRule(safeUrl) {
  return `body{background-image:url('${safeUrl}') !important;background-size:cover !important;background-attachment:fixed !important;background-position:center !important;background-repeat:no-repeat !important;}`;
}

function buildMobileFixedBackgroundRules(safeUrl) {
  return `body{position:relative;min-height:100vh;background-image:none !important;background-color:transparent !important;background-attachment:scroll !important;}body::after{content:"";position:fixed;top:0;left:0;width:100%;height:100vh;height:100lvh;pointer-events:none;z-index:-1;background-image:url('${safeUrl}') !important;background-size:cover !important;background-position:center !important;background-repeat:no-repeat !important;}html{background-color:var(--bg-primary,#0d1117) !important;}`;
}

export function buildBackgroundStyle(url, mobileUrl = '') {
  const desktop = safeBackgroundUrl(url);
  const mobile = safeBackgroundUrl(mobileUrl) || desktop;

  const rules = [];
  if (desktop && !isVideoMediaUrl(desktop)) {
    rules.push(buildBodyBackgroundRule(desktop));
  }
  if (mobile && !isVideoMediaUrl(mobile)) {
    rules.push(`@media (max-width: 767px){${buildMobileFixedBackgroundRules(mobile)}}`);
  }
  return rules.length ? `<style>${rules.join('')}</style>` : '';
}
