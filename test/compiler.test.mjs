import assert from 'node:assert/strict';
import test from 'node:test';
import { compileBrowserArtifacts } from '../src/lib/browser-compiler.mjs';
import { extractExactHosts } from '../src/lib/dns-compiler.mjs';
import { buildFilteredDomainSet } from '../src/lib/domain-trie.mjs';
import { preprocessLines } from '../src/lib/preprocessor.mjs';

test('DomainTrie 先排空白名单再压缩，防父域吞子域且仅对严格父域覆盖补 @@ 例外', () => {
  const { blocked, neededExceptions } = buildFilteredDomainSet(
    new Set(['example.com', 'ads.example.com', 'sub.ads.example.com', 'parent.net', 'a.parent.net']),
    new Set(['example.com', 'api.parent.net', 'unrelated.org']),
  );

  // example.com 被放行，但其子域 ads.example.com 必须保留，且 sub.ads.example.com 被 ads.example.com 压缩
  assert.deepEqual(blocked, ['ads.example.com', 'parent.net']);
  // 只有被 parent.net 覆盖的 api.parent.net 需要补 @@ 例外；example.com 和 unrelated.org 不应冗余输出
  assert.deepEqual(neededExceptions, ['@@||api.parent.net^']);
});

test('preprocessor 正确处理 !#if / !#elif / !#else 且不混入 Firefox 专属宏', () => {
  const raw = [
    '!#if env_firefox',
    'example.com##^script:has-text(firefoxOnly)',
    '!#elif ext_ublock',
    'example.com##+js(uboOnly)',
    '!#else',
    'example.com#%#//scriptlet("adgOnly")',
    '!#endif',
  ].join('\n');

  assert.deepEqual(preprocessLines(raw, 'ubo'), ['example.com##+js(uboOnly)']);
  assert.deepEqual(preprocessLines(raw, 'adguard'), ['example.com#%#//scriptlet("adgOnly")']);
  assert.deepEqual(preprocessLines(raw, 'lite'), ['example.com#%#//scriptlet("adgOnly")']);
});

test('hosts 精确提取：不反转 $badfilter，保留精确子域并正确解析 HOSTS 源', async () => {
  const { hostsRules } = await extractExactHosts({
    dnsSources: [
      {
        content: [
          '||ads.example.com^',
          '||sub.ads.example.com^',
          '||good.com^',
          '||good.com^$badfilter',
          '||cdn.site.com^$denyallow=ok.cdn.site.com',
        ].join('\n'),
      },
    ],
    hostsSources: [
      {
        content: '0.0.0.0 track.host.net other.host.net # inline comment\n127.0.0.1 localhost',
      },
    ],
    staticDnsDomains: new Set(['static.ad.io']),
    allowDomains: new Set(['other.host.net']),
    badfilterDomains: new Set(),
  });

  assert.deepEqual(hostsRules, [
    '0.0.0.0 ads.example.com',
    '0.0.0.0 static.ad.io',
    '0.0.0.0 sub.ads.example.com',
    '0.0.0.0 track.host.net',
  ]);
});

test('browser-compiler：隔离各端白名单、保留 $important、严控 Lite 扩展 CSS 并补齐 DNS 子域例外', () => {
  const res = compileBrowserArtifacts({
    downloaded: {
      ublock: [
        {
          content: [
            '@@||ubo-only-allow.com^',
            '||force.example.com^$important',
          ].join('\n'),
        },
      ],
      adguard: [
        {
          content: '||ubo-only-allow.com^',
        },
      ],
      abp_pc: [],
      abp_mobile: [
        {
          content: [
            'example.com##.ad-box',
            'example.com##div:has-text(Sponsored)',
            'example.com##+js(set-constant, ads, false)',
            '||bad.com/ad.js$script,removeparam=utm_source',
            '@@||example.com^$elemhide',
          ].join('\n'),
        },
      ],
      allow: [],
    },
    staticContent: '',
    dnsBlockedDomains: new Set(['tracker.net']),
    globalAllowDomains: new Set(['api.tracker.net']),
  });

  // 1) uBO 专属白名单不跨端污染 AdGuard
  assert.equal(res.filterRules.includes('||ubo-only-allow.com^'), false);
  assert.ok(res.adguardRules.includes('||ubo-only-allow.com^'));

  // 2) $important 修饰符语义完整保留
  assert.ok(res.filterRules.includes('||force.example.com^$important'));

  // 3) DNS 子域白名单在三端均自动补回 @@ 例外
  assert.ok(res.filterRules.includes('@@||api.tracker.net^'));
  assert.ok(res.adguardRules.includes('@@||api.tracker.net^'));
  assert.ok(res.filterLiteRules.includes('@@||api.tracker.net^'));

  // 4) Lite 仅留基础 CSS，拦截扩展 CSS (:has-text)、+js 与 removeparam
  assert.ok(res.filterLiteRules.includes('example.com##.ad-box'));
  assert.equal(res.filterLiteRules.some((r) => r.includes(':has-text')), false);
  assert.equal(res.filterLiteRules.some((r) => r.includes('+js')), false);
  assert.equal(res.filterLiteRules.some((r) => r.includes('removeparam')), false);

  // 5) AdGuard 自动转换 +js，且 adguard-element 包含 $elemhide
  assert.ok(res.adguardElementRules.some((r) => r.includes('#%#//scriptlet')));
  assert.ok(res.adguardElementRules.includes('@@||example.com^$elemhide'));
});

test('abp_pc 仅分发给 uBO，不混入 AdGuard 综合与元素产物', () => {
  const res = compileBrowserArtifacts({
    downloaded: {
      ublock: [],
      adguard: [],
      abp_pc: [
        {
          content: [
            '||pc-only-ad.example.com^',
            'pc.example.com##.desktop-sidebar-ad',
          ].join('\n'),
        },
      ],
      abp_mobile: [],
      allow: [],
    },
    staticContent: '',
    dnsBlockedDomains: new Set(),
    globalAllowDomains: new Set(),
  });

  assert.ok(res.filterRules.includes('||pc-only-ad.example.com^'));
  assert.ok(res.filterRules.includes('pc.example.com##.desktop-sidebar-ad'));
  assert.equal(res.adguardRules.includes('||pc-only-ad.example.com^'), false);
  assert.equal(res.adguardElementRules.includes('pc.example.com##.desktop-sidebar-ad'), false);
});

test('uBO 与 uBOL 均剔除非受信任源语法（uritransform、urlskip、replace、trusted-*）', () => {
  const res = compileBrowserArtifacts({
    downloaded: {
      ublock: [
        {
          ubol: true,
          content: [
            '$uritransform=/#Echobox=[\\d]{10}$//,to=iltalehti.fi|hs.fi',
            '.php?*&p=http$doc,to=awin1.com,urlskip=?p',
            '.php?*&ued=http$doc,to=awin1.com,urlskip=?ued',
            '||example.com/api$replace=/foo/bar/',
            'example.com##+js(trusted-click-element, button.accept)',
            'example.com##+js(set-constant, ads, false)',
            '||normal-ad.example.com/ad.js$script',
          ].join('\n'),
        },
      ],
      adguard: [],
      abp_pc: [],
      abp_mobile: [],
      allow: [],
    },
    staticContent: '',
    dnsBlockedDomains: new Set(),
    globalAllowDomains: new Set(),
  });

  for (const list of [res.filterRules, res.filterUbolRules]) {
    assert.equal(list.some((r) => r.includes('uritransform')), false);
    assert.equal(list.some((r) => r.includes('urlskip')), false);
    assert.equal(list.some((r) => r.includes('replace=')), false);
    assert.equal(list.some((r) => r.includes('trusted-click-element')), false);
    assert.ok(list.includes('example.com##+js(set-constant, ads, false)'));
    assert.ok(list.includes('||normal-ad.example.com/ad.js$script'));
  }
});

test('filter-ubol.txt 仅收录 ubol: true 源与 static，剔除 MV3 不支持语法并保留过程式元素过滤', () => {
  const res = compileBrowserArtifacts({
    downloaded: {
      ublock: [],
      adguard: [],
      abp_pc: [
        {
          ubol: false,
          content: '||should-not-enter-ubol.example.com^',
        },
        {
          ubol: true,
          content: [
            '||cn-ad.example.com/banner.js$script,3p',
            '||track.example.com^$removeparam=utm_source',
            '||track.example.com^$removeparam=/^utm_/',
            '||bad.example.com^$csp=script-src none',
            '/^https:\\/\\/ad\\.[a-z]+\\.com\\/$/$script',
            'example.com##div:has-text(广告)',
            'example.com##^script:has-text(adblock)',
          ].join('\n'),
        },
      ],
      abp_mobile: [],
      allow: [],
    },
    staticContent: '||static-ubol.example.com^',
    dnsBlockedDomains: new Set(['dns-should-not-enter-ubol.net']),
    globalAllowDomains: new Set(),
  });

  // 仅收录标记 ubol: true 的源与 static.txt，不含未标记源和 DNS 域名
  assert.ok(res.filterUbolRules.includes('||static-ubol.example.com^'));
  assert.ok(res.filterUbolRules.includes('||cn-ad.example.com/banner.js$script,3p'));
  assert.ok(res.filterUbolRules.includes('||track.example.com^$removeparam=utm_source'));
  assert.ok(res.filterUbolRules.includes('example.com##div:has-text(广告)'));

  assert.equal(res.filterUbolRules.includes('||should-not-enter-ubol.example.com^'), false);
  assert.equal(res.filterUbolRules.includes('||dns-should-not-enter-ubol.net^'), false);

  // 剔除 MV3 DNR 不支持的正则 removeparam、$csp、正则网络规则与 ##^ HTML 过滤
  assert.equal(res.filterUbolRules.some((r) => r.includes('removeparam=/')), false);
  assert.equal(res.filterUbolRules.some((r) => r.includes('$csp=')), false);
  assert.equal(res.filterUbolRules.some((r) => r.startsWith('/^https:')), false);
  assert.equal(res.filterUbolRules.some((r) => r.includes('##^')), false);
});