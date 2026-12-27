import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ACCENT_PRESETS, COLOR_PRESETS, CUSTOM_COLOR_MODES, DEFAULT_GLASS_THEME_OPTIONS,
  DEFAULT_THREE_NET_PANEL_COUNT, MAX_THREE_NET_PANEL_COUNT, MIN_THREE_NET_PANEL_COUNT,
  applyCustomColors, applyGlassThemeOptions, applyMikusThemeOptions,
  getColorPreset, getColorPresetKey, getMikusAssetUrl, getThreeNetPanelCount,
  isMikusThemeEnabled, isThemeOptionEnabled, isVideoUrl, normalizeThemeOptions,
  mergeGlassThemeOptions, parseWallpaperUrls, resolveGlassThemeOptions, setMikusThemeClass, syncGlassThemeAccent
} from '../src/frontend/utils/themeOptions.js'
import {
  ADMIN_DISPLAY_MODES, DASHBOARD_VIEWS, DEFAULT_DISPLAY_MODE, normalizeDashboardView,
  normalizeDisplayMode, resolveDisplayMode
} from '../src/frontend/utils/displayMode.js'

test('defaults are immutable, invalid input is ignored and custom settings survive a round trip', () => {
  assert.ok(Object.isFrozen(DEFAULT_GLASS_THEME_OPTIONS))
  const defaults = {
    appearance_mode: 'auto', accent_color: 'monochrome', main_width: 85, blur_value: 5,
    light_surface_alpha: 0.5, dark_surface_alpha: 0.5, bg_mask_opacity: 0.15,
    bg_desktop_urls: '', bg_mobile_urls: '', bg_rotation_mode: 'fixed', bg_rotation_minutes: 15,
    bg_poster_url: '', bg_position: 'center', mobile_disable_video_bg: false,
    logo_url: '', logo_shape: 'original', desktop_default_view: 'card', mobile_default_view: 'compact',
    show_overview: true, show_overview_online: true, show_overview_speed: true,
    show_overview_traffic: true, show_overview_value: true, default_currency: 'CNY',
    three_net_panel_count: 3, hide_extra_footer: false, custom_footer_text: ''
  }
  for (const input of [undefined, null, 5, false, 'dark', ['light']]) {
    assert.deepEqual(normalizeThemeOptions(input), {})
    assert.deepEqual(resolveGlassThemeOptions(input), defaults)
  }
  const original = Object.freeze({ accent_color: 'rose', custom: 123 })
  assert.equal(normalizeThemeOptions(original), original)
  assert.deepEqual(resolveGlassThemeOptions(original), { ...defaults, ...original })
  assert.deepEqual(applyGlassThemeOptions({}), defaults)
  assert.doesNotThrow(syncGlassThemeAccent)
})

test('重置和保存只覆盖内置字段，保留目标站点最新的第三方配置', () => {
  const other = Object.freeze({ extra: { enabled: true }, accent_color: 'rose', three_net_panel_count: 7 })
  const reset = mergeGlassThemeOptions(other, DEFAULT_GLASS_THEME_OPTIONS)
  assert.deepEqual(reset, { ...DEFAULT_GLASS_THEME_OPTIONS, extra: { enabled: true } })
  const saved = mergeGlassThemeOptions({ ...other, extra: { id: 2 } }, { ...reset, unknown: 'ignored', main_width: 99 })
  assert.deepEqual(saved, { ...DEFAULT_GLASS_THEME_OPTIONS, extra: { id: 2 }, main_width: 99 })
  assert.equal(other.accent_color, 'rose')
})

test('numeric options clamp both boundaries, preserve zero and reject missing or invalid input', () => {
  const limits = {
    main_width: [70, 100], blur_value: [0, 24], light_surface_alpha: [0.15, 0.95],
    dark_surface_alpha: [0.15, 0.95], bg_mask_opacity: [0, 0.6],
    bg_rotation_minutes: [1, 1440], three_net_panel_count: [0, 8]
  }
  for (const [key, [min, max]] of Object.entries(limits)) {
    const get = value => resolveGlassThemeOptions({ [key]: value })[key]
    for (const value of [-1, '0', 0, min]) assert.equal(get(value), min, key)
    for (const value of [max, '9999']) assert.equal(get(value), max, key)
    for (const value of [null, undefined, '', ' ', 'invalid', {}, [], false, NaN, Infinity]) {
      assert.equal(get(value), DEFAULT_GLASS_THEME_OPTIONS[key], key)
    }
  }
  const options = resolveGlassThemeOptions({
    blur_value: '8.2', main_width: '91', bg_rotation_minutes: '4.9',
    light_surface_alpha: 0.345, dark_surface_alpha: '0.637', bg_mask_opacity: 0.156
  })
  assert.equal(options.main_width, 91)
  assert.equal(options.blur_value, 8)
  assert.equal(options.bg_rotation_minutes, 5)
  assert.equal(options.light_surface_alpha, 0.35)
  assert.equal(options.dark_surface_alpha, 0.64)
  assert.equal(options.bg_mask_opacity, 0.16)
})

test('theme enums accept mixed case and surrounding whitespace', () => {
  const options = resolveGlassThemeOptions({
    appearance_mode: ' Dark ', accent_color: ' EMERALD ', bg_rotation_mode: 'Interval ',
    bg_position: ' TOP ', logo_shape: ' Circle', default_currency: 'usd',
    desktop_default_view: ' Compact ', mobile_default_view: ' LIST '
  })
  assert.equal(options.appearance_mode, 'dark')
  assert.equal(options.accent_color, 'emerald')
  assert.equal(options.bg_rotation_mode, 'interval')
  assert.equal(options.bg_position, 'top')
  assert.equal(options.logo_shape, 'circle')
  assert.equal(options.default_currency, 'USD')
  assert.equal(options.desktop_default_view, 'compact')
  assert.equal(options.mobile_default_view, 'table')
})

test('enums and overview flags validate independently', () => {
  const valid = {
    appearance_mode: 'dark', accent_color: 'emerald', bg_rotation_mode: 'interval',
    bg_position: 'top', logo_shape: 'circle', desktop_default_view: 'compact',
    mobile_default_view: 'table', default_currency: 'USD'
  }
  for (const [key, value] of Object.entries(valid)) {
    assert.equal(resolveGlassThemeOptions({ [key]: value })[key], value)
    for (const invalid of ['other', null, '', {}, ['dark']]) {
      assert.equal(resolveGlassThemeOptions({ [key]: invalid })[key], DEFAULT_GLASS_THEME_OPTIONS[key])
    }
  }
  for (const [key, fallback] of Object.entries(DEFAULT_GLASS_THEME_OPTIONS)) {
    if (typeof fallback !== 'boolean') continue
    const get = value => resolveGlassThemeOptions({ [key]: value })[key]
    for (const value of [true, 'true', '1', 1]) assert.equal(get(value), true, key)
    for (const value of [false, 'false', '0', 0]) assert.equal(get(value), false, key)
    for (const value of [null, '', 'invalid']) assert.equal(get(value), fallback, key)
  }
})

test('wallpaper, poster, logo and footer fields handle whitespace and reject unsafe media sources', () => {
  const unsafe = [
    'javascript:alert(1)', 'vbscript:msgbox(1)', ' DATA:text/html;base64 ', 'blob:https://example.org/x',
    'file:///etc/passwd', '//example.org/img', '/\\example.org', '/\t/example.org', 'ftp://example.org',
    'relative', 'https://', null, {}, 42
  ]
  for (const value of unsafe) {
    const resolved = resolveGlassThemeOptions({ logo_url: value, bg_poster_url: value })
    assert.equal(resolved.logo_url, '')
    assert.equal(resolved.bg_poster_url, '')
    assert.deepEqual(parseWallpaperUrls(value), [])
  }
  const resolved = resolveGlassThemeOptions({
    bg_desktop_urls: '  /one.jpg, /two.png  ', bg_mobile_urls: '\n /three.jpg \r',
    custom_footer_text: '  Hello   world!  ', bg_poster_url: ' /poster.jpg ', logo_url: ' https://example.org/logo.svg '
  })
  assert.equal(resolved.bg_desktop_urls, '/one.jpg, /two.png')
  assert.equal(resolved.bg_mobile_urls, '/three.jpg')
  assert.equal(resolved.bg_poster_url, '/poster.jpg')
  assert.equal(resolved.logo_url, 'https://example.org/logo.svg')
  assert.equal(resolved.custom_footer_text, 'Hello   world!')
})

test('wallpaper lists split mixed delimiters, deduplicate in order and skip invalid entries', () => {
  const urls = ['https://example.org/a.jpg', 'http://example.org/b.webm', '/c', '/d?q=4#hash']
  const input = ' https://example.org/a.jpg, , http://example.org/b.webm\r\n /c\r/d?q=4#hash, /c\n'
  assert.deepEqual(parseWallpaperUrls(input), urls)
  assert.deepEqual(parseWallpaperUrls([input, 1, null, '/c, /e\n//example.org', urls[0]]), [...urls, '/e'])
  assert.deepEqual(parseWallpaperUrls('  , \n'), [])
})

test('上传的光栅壁纸保留 data URI 逗号，禁止 SVG 和 HTML 载荷', () => {
  for (const type of ['png', 'jpeg', 'jpg', 'webp', 'gif', 'avif']) {
    const data = 'data:image/' + type + ';base64,/9j+ A0=='
    assert.deepEqual(parseWallpaperUrls('  ' + data + '\r\n/a.jpg,/b.webp\n' + data), [data, '/a.jpg', '/b.webp'])
    assert.equal(resolveGlassThemeOptions({ bg_poster_url: data }).bg_poster_url, data)
    assert.equal(resolveGlassThemeOptions({ bg_mobile_urls: [data] }).bg_mobile_urls, data)
    assert.equal(isVideoUrl(data), false)
  }
  for (const data of ['data:image/svg+xml;base64,/abc', 'data:text/html,/abc', 'data:image/png;base64,AAAA<script>']) {
    assert.deepEqual(parseWallpaperUrls(data), [])
    assert.equal(resolveGlassThemeOptions({ bg_poster_url: data }).bg_poster_url, '')
  }
})

test('video detection examines the pathname only and ignores case', () => {
  for (const url of ['/a.mp4', 'https://example.org/b.WEBM?x=1#position', '/c.Mp4#t=0', 'd.webm?x=.png']) {
    assert.equal(isVideoUrl(url), true, url)
  }
  for (const url of ['', null, '/a.jpg', '/x.webp?v=film.mp4', '/file#b.webm', '/x.mp4.png', '/v.webm/', 'https://host.mp4']) {
    assert.equal(isVideoUrl(url), false)
  }
})

test('dashboard aliases migrate in both default views without changing admin display modes', () => {
  assert.deepEqual(DASHBOARD_VIEWS, ['card', 'compact', 'table'])
  for (const [values, expected] of [
    [['bar', 'ring', 'map', 'card', ' CARD '], 'card'], [['list', 'table'], 'table'], [['compact'], 'compact']
  ]) {
    for (const view of values) {
      assert.equal(normalizeDashboardView(view, 'compact'), expected)
      assert.equal(normalizeDashboardView('unknown', view), expected)
      const resolved = resolveGlassThemeOptions({ desktop_default_view: view, mobile_default_view: view })
      assert.equal(resolved.desktop_default_view, expected)
      assert.equal(resolved.mobile_default_view, expected)
    }
  }
  assert.equal(normalizeDashboardView(''), 'card')
  assert.equal(normalizeDashboardView(null, 'unknown'), 'card')
  assert.equal(normalizeDashboardView(['table'], 'compact'), 'compact')
  assert.equal(DEFAULT_DISPLAY_MODE, 'bar')
  assert.deepEqual(ADMIN_DISPLAY_MODES, ['bar', 'ring', 'table'])
  assert.equal(normalizeDisplayMode('ring'), 'ring')
  assert.equal(normalizeDisplayMode('compact', 'ring'), 'ring')
  assert.equal(resolveDisplayMode({ display_mode: 'list' }), 'table')
  assert.equal(resolveDisplayMode({ display_mode: 'map' }), 'bar')
})

test('首次绘制使用与单色预设一致的主色和文字色，悬停向文字色混合', () => {
  const css = readFileSync(new URL('../src/frontend/styles/glass.css', import.meta.url), 'utf8')
  const mono = ACCENT_PRESETS[0]
  assert.equal(mono.key, 'monochrome')
  assert.equal(mono.labelKey, 'accentMonochrome')
  assert.equal(mono.dark.primary, '#f4f4f5')
  assert.equal(mono.dark.rgb, '244, 244, 245')
  assert.equal(mono.light.primary, '#18181b')
  assert.equal(mono.light.rgb, '24, 24, 27')
  for (const [selector, mode] of [[':root, body:not(.light)', 'dark'], ['body.light', 'light']]) {
    const block = css.split(selector + ' {')[1].split('}')[0]
    assert.ok(block.includes('--accent-primary: ' + mono[mode].primary + ';'))
    assert.ok(block.includes('--accent-primary-rgb: ' + mono[mode].rgb + ';'))
    assert.ok(block.includes('--on-accent: ' + mono[mode].onAccent + ';'))
  }
  const hover = css.match(/\.btn-primary:hover[^{]*\{[^}]*color-mix\(in srgb, var\(--accent-primary\) (\d+)%, var\(--on-accent\)\)/)
  assert.ok(hover)
  const weight = Number(hover[1]) / 100
  assert.ok(weight > 0 && weight < 1)
  const rgb = hex => hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
  const luminance = channels => channels.reduce((sum, v, index) => {
    const linear = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    return sum + linear * [0.2126, 0.7152, 0.0722][index]
  }, 0)
  for (const preset of ACCENT_PRESETS) {
    for (const mode of ['light', 'dark']) {
      const fg = rgb(preset[mode].onAccent)
      const bg = rgb(preset[mode].primary)
      const mixed = bg.map((value, i) => value * weight + fg[i] * (1 - weight))
      for (const background of [bg, mixed]) {
        const [dark, light] = [luminance(fg), luminance(background)].sort((a, b) => a - b)
        assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, preset.key + ' ' + mode)
      }
    }
  }
  const drawer = readFileSync(new URL('../src/frontend/components/ThemeConfigDrawer.vue', import.meta.url), 'utf8')
  const swatch = drawer.match(/\.swatches button\s*\{([^}]+)\}/)[1]
  assert.match(swatch, /box-shadow: inset 0 0 0 1px rgba\(128, 128, 128, 0\.35\)/)
  assert.match(swatch, /color: var\(--swatch-fg\)/)
})

test('glass variables use the active palette, update in place and keep both body rules', t => {
  const original = globalThis.document
  t.after(() => {
    if (original === undefined) delete globalThis.document
    else globalThis.document = original
  })
  const styles = []
  const props = {}
  const classes = new Set(['mikus-theme'])
  let removed = false
  globalThis.document = {
    documentElement: { style: { setProperty: (key, value) => { props[key] = value } } },
    body: { classList: { contains: key => classes.has(key), remove: key => classes.delete(key) } },
    head: { appendChild: style => styles.push(style) },
    createElement: tag => ({ tag }),
    getElementById: id => id === 'mikus-global-sakura-background'
      ? { remove: () => { removed = true } }
      : styles.find(style => style.id === id)
  }
  applyGlassThemeOptions({ main_width: 92, blur_value: 0, light_surface_alpha: 0.72, dark_surface_alpha: 0.23, bg_mask_opacity: 0 })
  assert.equal(props['--main-width'], '92vw')
  assert.equal(props['--glass-blur'], '0px')
  assert.equal(props['--glass-alpha-light'], '0.72')
  assert.equal(props['--glass-alpha-dark'], '0.23')
  assert.equal(props['--bg-mask-opacity'], '0')
  assert.equal(props['--accent-primary'], '#f4f4f5')
  assert.equal(props['--on-accent'], '#111827')
  assert.equal(styles[0].tag, 'style')
  assert.equal(styles[0].id, 'cfsm-glass-theme-vars')
  assert.match(styles[0].textContent, /body:not\(\.light\)\s*\{[^}]*#f4f4f5/)
  assert.match(styles[0].textContent, /body\.light\s*\{[^}]*#18181b/)
  assert.deepEqual(ACCENT_PRESETS.map(item => item.key), ['monochrome', 'blue', 'emerald', 'indigo', 'cyan', 'amber', 'rose'])
  assert.equal(ACCENT_PRESETS[1].dark.primary, '#38bdf8')
  assert.equal(ACCENT_PRESETS[1].light.primary, '#2563eb')
  for (const preset of ACCENT_PRESETS) {
    classes.add('light')
    applyCustomColors({ accent_color: preset.key })
    for (const mode of ['light', 'dark']) {
      if (mode === 'dark') {
        classes.delete('light')
        syncGlassThemeAccent()
      }
      const expectedText = mode === 'light' ? '#ffffff' : preset.key === 'monochrome' ? '#111827' : '#071527'
      assert.equal(preset[mode].onAccent, expectedText)
      assert.equal(props['--on-accent'], expectedText)
      const selector = mode === 'light' ? 'body.light' : 'body:not(.light)'
      const rule = styles[0].textContent.split(selector)[1].split('}')[0]
      assert.ok(rule.includes('--on-accent: ' + expectedText + ';'))
      for (const field of ['primary', 'soft', 'glow', 'rgb']) {
        const variable = field === 'primary' ? '--accent-primary' : '--accent-primary-' + field
        assert.ok(preset[mode][field])
        assert.equal(props[variable], preset[mode][field])
        assert.ok(styles[0].textContent.includes(preset[mode][field]))
      }
    }
  }
  assert.equal(styles.length, 1)
  setMikusThemeClass(true)
  assert.equal(classes.has('mikus-theme'), false)
  assert.equal(removed, true)
})

test('legacy helpers still work without reactivating the old theme', () => {
  assert.equal(isMikusThemeEnabled({ mikus: true }), false)
  assert.doesNotThrow(() => applyMikusThemeOptions({ mikus: true }))
  assert.equal(getMikusAssetUrl('/icon.png'), '/mikus/icon.png')
  assert.equal(isThemeOptionEnabled({ option: 'off' }, 'option'), false)
  assert.equal(isThemeOptionEnabled({ option: 1 }, 'option'), true)
  assert.equal(getColorPresetKey({ color_preset: 'ocean' }), 'ocean')
  assert.equal(getColorPreset('unknown'), COLOR_PRESETS[0])
  assert.deepEqual(CUSTOM_COLOR_MODES, ['dark', 'light'])
  assert.equal(getThreeNetPanelCount(), DEFAULT_THREE_NET_PANEL_COUNT)
  assert.equal(getThreeNetPanelCount({ three_net_panel_count: '0' }), MIN_THREE_NET_PANEL_COUNT)
  assert.equal(getThreeNetPanelCount({ three_net_panel_count: '8' }), MAX_THREE_NET_PANEL_COUNT)
})
