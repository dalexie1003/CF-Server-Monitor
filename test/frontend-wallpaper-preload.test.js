import assert from 'node:assert/strict';
import test from 'node:test';

import worker from '../src/index.js';
import { serveFrontend } from '../src/handlers/frontend.js';
import {
  buildBackgroundStyle,
  buildWallpaperPreloadTags,
  isVideoMediaUrl,
  parseWallpaperUrlList
} from '../src/utils/csp.js';
import { clearAppearanceSettingsCache, clearSiteSettingsCache } from '../src/utils/settings.js';

test('isVideoMediaUrl 只按路径末尾的视频扩展名判断，忽略大小写、查询和片段', () => {
  for (const url of [
    'https://cdn.example/scene.mp4', 'http://cdn.example/a.WEBM?x=1#frame',
    '/movie.MP4#preview', 'clip.webm?quality=high', 'clip.mp4?name=x.jpg', 'clip.WEBM'
  ]) {
    assert.equal(isVideoMediaUrl(url), true, url);
  }
  for (const url of [
    '/a.webp', 'photo.png', '/b.jpg', 'c.jpeg', 'd.gif', 'e.avif', '/a.mp4.jpg',
    '/a.png?file=x.mp4', 'a.jpg#x.webm', 'https://example.mp4', '', null, undefined, 42, ['a.mp4']
  ]) {
    assert.equal(isVideoMediaUrl(url), false, String(url));
  }
});

test('parseWallpaperUrlList 支持混合分隔符、数组和空配置，保留有效地址的顺序', () => {
  assert.deepEqual(
    parseWallpaperUrlList(' https://a.example/x.webp , ,\r\n /b.png \nhttp://c.example/c.jpg\r/d.mp4, '),
    ['https://a.example/x.webp', '/b.png', 'http://c.example/c.jpg', '/d.mp4']
  );
  assert.deepEqual(parseWallpaperUrlList([' /a , /b', null, '/c\n/d']), ['/a', '/b', '/c', '/d']);
  for (const value of [undefined, null, '', [], ' , \n\r']) {
    assert.deepEqual(parseWallpaperUrlList(value), []);
  }
});

test('parseWallpaperUrlList 拒绝不安全协议、无效主机、控制字符和协议相对路径', () => {
  const rejected = [
    'JaVaScRiPt:alert(1)', 'vbscript:msgbox(1)', 'data:image/png;base64,AAAA',
    'blob:https://cdn.example/a', 'file:///a.png', 'ftp://host/a.png',
    '//evil.example/a.jpg', '/\\evil.example/a.jpg', 'relative.jpg', '../a.png',
    'https://', 'https:///a.jpg', 'https://bad host/a', 'http://host:99999/a',
    '/bad\u0000.jpg', 'https://foo\texample/a', '/foo\u007fbar'
  ];
  assert.deepEqual(parseWallpaperUrlList(rejected.join('\n')), []);
});

test('buildBackgroundStyle 仅有视频或未配置时不生成空样式', () => {
  assert.equal(buildBackgroundStyle('/desktop.mp4'), '');
  assert.equal(buildBackgroundStyle('', '/mobile.WEBM?q=1'), '');
  assert.equal(buildBackgroundStyle('/a.MP4#frame', 'b.webm'), '');
  assert.equal(buildBackgroundStyle('', ''), '');
});

test('buildBackgroundStyle 桌面视频或空背景不影响移动端静态图', () => {
  for (const desktop of ['/desktop.webm', '']) {
    const html = buildBackgroundStyle(desktop, '/phone.webp');
    assert.doesNotMatch(html, /body\{background-image:|desktop\.webm/);
    assert.match(html, /<style>@media \(max-width: 767px\).*body::after\{[^}]*background-image:url\('\/phone.webp'\) !important/);
  }
});

test('buildBackgroundStyle 明确指定移动视频时不回退到桌面静态图', () => {
  const html = buildBackgroundStyle('/desktop.jpg', '/phone.mp4');
  assert.match(html, /body\{background-image:url\('\/desktop.jpg'\) !important/);
  assert.doesNotMatch(html, /@media|body::after|phone\.mp4/);
});

test('buildBackgroundStyle 静态图保持桌面规则及移动端覆盖和回退', () => {
  for (const mobile of ['', '/phone.png']) {
    const html = buildBackgroundStyle('/desktop.jpg', mobile);
    assert.match(html, /^<style>body\{background-image:url\('\/desktop.jpg'\) !important/);
    assert.match(html, /@media \(max-width: 767px\).*body::after\{/);
    assert.ok(html.split('body::after')[1].includes(`background-image:url('${mobile || '/desktop.jpg'}') !important`));
  }
});

test('buildWallpaperPreloadTags 按来源顺序为所有 HTTPS 域名去重预连接，只预加载主题首图', () => {
  const tags = buildWallpaperPreloadTags({
    cspStatic: 'https://static.example/, https://a.example, https://static.example, http://ignored.example',
    themeOptions: {
      bg_desktop_urls: 'javascript:bad, https://A.example:443/a.png\nhttps://b.example/b.mp4, /local.png',
      bg_mobile_urls: ['https://m.example/m.jpg', 'https://other.example:8443/m2.jpg', 'http://plain.example/a.jpg'],
      bg_poster_url: 'https://poster.example/cover.png'
    },
    customBg: 'https://fallback.example/bg.jpg',
    customBgMobile: 'https://phone.example/bg.jpg'
  });
  const origins = [
    'https://static.example', 'https://a.example', 'https://b.example',
    'https://m.example', 'https://other.example:8443', 'https://poster.example',
    'https://fallback.example', 'https://phone.example'
  ];
  assert.deepEqual(tags.split('\n'), [
    ...origins.flatMap(origin => [
      `<link rel="preconnect" href="${origin}" crossorigin>`,
      `<link rel="dns-prefetch" href="${origin}">`
    ]),
    '<link rel="preload" as="image" fetchpriority="high" href="https://A.example:443/a.png" media="(min-width: 768px)">',
    '<link rel="preload" as="image" fetchpriority="high" href="https://m.example/m.jpg" media="(max-width: 767px)">'
  ]);
});

test('buildWallpaperPreloadTags 相同图片、仅桌面或仅移动图片只加载一次且不限制屏宽', () => {
  for (const options of [
    { customBg: ' /bg.jpg ', customBgMobile: '/bg.jpg' },
    { customBg: '/bg.jpg', themeOptions: null },
    { customBgMobile: '/bg.jpg', themeOptions: { bg_mobile_urls: 'vbscript:bad' } }
  ]) {
    assert.equal(buildWallpaperPreloadTags(options),
      '<link rel="preload" as="image" fetchpriority="high" href="/bg.jpg">');
  }
  assert.equal(buildWallpaperPreloadTags({ customBg: 'http://plain.example/bg.png' }),
    '<link rel="preload" as="image" fetchpriority="high" href="http://plain.example/bg.png">');
  assert.equal(buildWallpaperPreloadTags(), '');
});

test('buildWallpaperPreloadTags 视频只加载静态封面，混合配置保留另一端图片并去重', () => {
  const cover = '<link rel="preload" as="image" fetchpriority="high" href="/cover.jpg">';
  const photo = '<link rel="preload" as="image" fetchpriority="high" href="/photo.jpg">';
  const themeOptions = { bg_poster_url: ' /cover.jpg ' };
  assert.equal(buildWallpaperPreloadTags({
    customBg: '/a.MP4?x=1', customBgMobile: '/b.webm#frame', themeOptions
  }), cover);
  for (const [customBg, customBgMobile] of [['/a.mp4', '/photo.jpg'], ['/photo.jpg', '/b.WEBM']]) {
    const [desktop, mobile] = customBg === '/a.mp4' ? [cover, photo] : [photo, cover];
    assert.equal(buildWallpaperPreloadTags({ customBg, customBgMobile, themeOptions }), [
      desktop.replace('>', ' media="(min-width: 768px)">'),
      mobile.replace('>', ' media="(max-width: 767px)">')
    ].join('\n'));
  }
  assert.equal(buildWallpaperPreloadTags({ customBg: '/a.mp4', customBgMobile: '/cover.jpg', themeOptions }), cover);
  assert.equal(buildWallpaperPreloadTags({ themeOptions: { bg_desktop_urls: '/a.mp4', bg_poster_url: '/b.webm' } }), '');
  assert.equal(buildWallpaperPreloadTags({ customBg: '/a.webm' }), '');
  assert.equal(buildWallpaperPreloadTags({ customBg: '/photo.jpg', themeOptions }), photo);
});

test('buildWallpaperPreloadTags 转义 href，过滤主题列表、自定义壁纸和封面中的危险地址', () => {
  assert.equal(buildWallpaperPreloadTags({ customBg: `/bg.jpg?a="x"&b='<tag>'` }),
    '<link rel="preload" as="image" fetchpriority="high" href="/bg.jpg?a=&quot;x&quot;&amp;b=&#39;&lt;tag&gt;&#39;">');
  for (const unsafe of ['javascript:alert(1)', 'vbscript:bad', 'data:image/png;base64,AAAA', '//evil.example/a.jpg', '/a\nb']) {
    assert.equal(buildWallpaperPreloadTags({ customBg: unsafe, customBgMobile: unsafe }), '');
    assert.equal(buildWallpaperPreloadTags({ customBg: '/a.mp4', themeOptions: { bg_poster_url: unsafe } }), '');
  }
  assert.equal(buildWallpaperPreloadTags({ themeOptions: { bg_desktop_urls: 'blob:bad, //evil.example/a.jpg' } }), '');
});

const page = '<!doctype html><html><head><title>Old</title></head><body></body></html>';

test('背景样式拒绝非图片协议、控制字符、CSS 与 HTML 注入', () => {
  for (const unsafe of [
    '</style><script>alert(1)</script>', '/a</sTyLe><script>alert(1)</script>',
    'javascript:alert(1)', 'vbscript:bad', 'data:image/svg+xml;base64,AAAA', 'data:text/html;base64,AAAA',
    '//evil.example/bg', '/\\evil.example/bg', '/a"b', "/a'b", '/a<', '/a>', '/x\n', '/a\u0000b', '/a\u007fb',
    'https://host/a\r\nb', 'https://bad host/a', 'https:///a.jpg', 'data:image/png;base64,AAA\nA'
  ]) {
    assert.equal(buildBackgroundStyle(unsafe, unsafe), '', unsafe);
  }
  for (const url of ['http://cdn.example/bg.jpg', 'https://cdn.example/bg.jpg', '/img/scene.jpg']) {
    assert.ok(buildBackgroundStyle(url).includes("url('" + url + "')"));
  }
});

test('上传的光栅图片可作背景，且不预加载内嵌图或误取后续图片', () => {
  for (const type of ['png', 'jpeg', 'jpg', 'webp', 'gif', 'avif']) {
    const url = 'data:image/' + type + ';base64,/9j+AQ==';
    assert.ok(buildBackgroundStyle(url).includes("url('" + url + "')"));
    assert.ok(buildBackgroundStyle('', url).includes("url('" + url + "')"));
    assert.equal(buildWallpaperPreloadTags({ customBg: url, customBgMobile: url }), '');
    assert.equal(buildWallpaperPreloadTags({ themeOptions: { bg_desktop_urls: url + '\n/later.png' } }), '');
  }
});

test('移动端禁用视频时按主题列表、后台背景、桌面和封面顺序选择首图', () => {
  const themeOptions = {
    mobile_disable_video_bg: true, bg_poster_url: '/poster.jpg',
    bg_desktop_urls: '/desktop.mp4,/desktop.jpg', bg_mobile_urls: '/mobile.WEBM?q=1,/mobile.jpg'
  };
  const options = { themeOptions, customBg: '/fallback.jpg', customBgMobile: '/phone.jpg' };
  const check = mobile => assert.equal(buildWallpaperPreloadTags(options), [
    '<link rel="preload" as="image" fetchpriority="high" href="/poster.jpg" media="(min-width: 768px)">',
    '<link rel="preload" as="image" fetchpriority="high" href="' + mobile + '" media="(max-width: 767px)">'
  ].join('\n'));
  check('/mobile.jpg');
  themeOptions.bg_mobile_urls = '/mobile.webm';
  check('/phone.jpg');
  options.customBgMobile = '/clip.mp4';
  check('/desktop.jpg');
  themeOptions.bg_desktop_urls = '/desktop.mp4';
  check('/fallback.jpg');
  options.customBg = '/backup.mp4';
  assert.equal(buildWallpaperPreloadTags(options), '<link rel="preload" as="image" fetchpriority="high" href="/poster.jpg">');
});

test('serveFrontend 内置 dashboard 仅注入资源提示，壁纸样式交给前端', async () => {
  const env = {
    ASSETS: {
      async fetch(request) {
        assert.equal(new URL(request.url).pathname, '/dashboard.html');
        return new Response(page);
      }
    }
  };
  const response = await serveFrontend(new Request('https://dashboard.example/'), env, {
    csp_static: 'https://static.example',
    custom_bg: 'https://cdn.example/fallback.jpg',
    custom_bg_mobile: '/phone.png',
    theme_options: { bg_desktop_urls: '/first.jpg?price=$&size=2' }
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  const head = html.split('</head>')[0];
  assert.ok(head.includes('<link rel="preconnect" href="https://static.example" crossorigin>'));
  assert.ok(head.includes('<link rel="dns-prefetch" href="https://cdn.example">'));
  assert.ok(head.includes('<link rel="preload" as="image" fetchpriority="high" href="/first.jpg?price=$&amp;size=2" media="(min-width: 768px)">'));
  assert.ok(head.includes('href="/phone.png" media="(max-width: 767px)"'));
  assert.doesNotMatch(html, /body\{background-image:|body::after|!important/);
  const csp = response.headers.get('Content-Security-Policy');
  assert.match(csp, /img-src[^;]*https:\/\/static\.example/);
  assert.doesNotMatch(csp, /cdn\.example/);
});

test('异常主题配置不会阻断首页和后台，也不会隐式转换对象', async () => {
  const bad = Object.create(null);
  const nested = { toString: {}, valueOf: { nested: bad } };
  const env = { ASSETS: { fetch: async () => new Response(page) } };
  for (const value of [bad, nested, [bad, nested]]) {
    const themeOptions = { bg_desktop_urls: value, bg_mobile_urls: value, bg_poster_url: value, mobile_disable_video_bg: value };
    assert.equal(isVideoMediaUrl(value), false);
    assert.deepEqual(parseWallpaperUrlList(value), []);
    assert.equal(buildBackgroundStyle(value, value), '');
    assert.equal(buildWallpaperPreloadTags({ themeOptions, customBg: value, customBgMobile: value, cspStatic: value }), '');
    for (const path of ['/', '/admin']) {
      const response = await serveFrontend(new Request('https://dashboard.example' + path), env, {
        theme_options: themeOptions, custom_bg: value, custom_bg_mobile: value, csp_static: value, csp_api: value
      });
      assert.equal(response.status, 200);
      assert.doesNotMatch(await response.text(), /rel="preload"|rel="preconnect"/);
    }
  }
  assert.equal(buildWallpaperPreloadTags(null), '');
  assert.equal(buildWallpaperPreloadTags({ themeOptions: { get bg_mobile_urls() { throw new Error('bad'); } } }), '');
});

test('serveFrontend 外部主题保留静态背景及资源提示，视频不注入样式或图片预加载', async () => {
  const originalFetch = globalThis.fetch;
  const theme_url = 'https://github.com/example/theme/tree/main';
  const request = new Request('https://dashboard.example/');
  globalThis.fetch = async url => {
    assert.equal(url, 'https://raw.githubusercontent.com/example/theme/main/index.html');
    return new Response(page);
  };
  try {
    const custom_bg = 'https://cdn.example/bg.jpg';
    const custom_bg_mobile = '/phone.png';
    const response = await serveFrontend(request, {}, { theme_url, custom_bg, custom_bg_mobile });
    assert.equal(response.status, 200);
    const head = (await response.text()).split('</head>')[0];
    assert.ok(head.includes('<link rel="preconnect" href="https://cdn.example" crossorigin>'));
    assert.ok(head.includes('<link rel="dns-prefetch" href="https://cdn.example">'));
    assert.ok(head.includes('<link rel="preload" as="image" fetchpriority="high" href="https://cdn.example/bg.jpg"'));
    assert.ok(head.includes(buildBackgroundStyle(custom_bg, custom_bg_mobile)));

    const video = await serveFrontend(request, {}, { theme_url, custom_bg: 'https://cdn.example/bg.mp4' });
    assert.equal(video.status, 200);
    const html = await video.text();
    assert.ok(html.includes('<link rel="preconnect" href="https://cdn.example" crossorigin>'));
    assert.doesNotMatch(html, /<style>|background-image:|as="image"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function createConfigDb(appearance) {
  return {
    prepare(sql) {
      return {
        async first() {
          if (sql.includes("name='settings'")) return { name: 'settings' };
          if (sql.includes("key = 'site_options'")) return { value: JSON.stringify({ jwt_secret: 'x'.repeat(32) }) };
          if (sql.includes("key = 'appearance_options'")) return { value: JSON.stringify(appearance) };
          return null;
        },
        async all() { return { results: [] }; },
        async run() { return { success: true }; }
      };
    }
  };
}

test('GET /api/config 对外提供桌面和移动壁纸，未设置时分别返回空字符串', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request'); });
  const clearCaches = () => {
    clearSiteSettingsCache();
    clearAppearanceSettingsCache();
  };
  t.after(clearCaches);
  for (const appearance of [
    { custom_bg: 'https://cdn.example/bg.mp4', custom_bg_mobile: '/mobile.webp' },
    { custom_bg_mobile: '/only-mobile.png' },
    {}
  ]) {
    clearCaches();
    const env = { API_SECRET: 'test', DB: createConfigDb({ site_title: 'Test', ...appearance }) };
    const response = await worker.fetch(new Request('https://dashboard.example/api/config'), env);
    assert.equal(response.status, 200);
    const config = await response.json();
    assert.equal(config.site_title, 'Test');
    assert.equal(config.custom_bg, appearance.custom_bg || '');
    assert.equal(config.custom_bg_mobile, appearance.custom_bg_mobile || '');
  }
  assert.equal(fetch.mock.callCount(), 0);
});
