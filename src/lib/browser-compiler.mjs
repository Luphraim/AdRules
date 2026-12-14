import {
  AdblockSyntax,
  CosmeticRuleType,
  RuleCategory,
  RuleConverter,
  RuleGenerator,
  RuleParser,
} from '@adguard/agtree';
import { buildFilteredDomainSet, isValidDomain } from './domain-trie.mjs';
import { preprocessLines } from './preprocessor.mjs';

const PURE_BLOCK_RE = /^\|\|([a-z0-9._-]+)\^$/i;
const PURE_ALLOW_RE = /^@@\|\|([a-z0-9._-]+)\^$/i;
const BADFILTER_RE = /^\|\|([a-z0-9._-]+)\^\$badfilter$/i;
const TRUSTED_SCRIPTLET_RE = /^(?:\+js|script:inject)\(\s*['"]?trusted-/i;

// Lite 端明确允许的通用网络修饰符白名单
const LITE_ALLOWED_MODIFIERS = new Set([
  'third-party',
  'script',
  'image',
  'stylesheet',
  'xmlhttprequest',
  'subdocument',
  'media',
  'font',
  'object',
  'other',
  'popup',
  'domain',
  'important',
  'document',
  'elemhide',
  'generichide',
  'match-case',
]);

// uBOL (MV3 DNR) 自定义订阅安全兼容的网络修饰符白名单
const UBOL_ALLOWED_MODIFIERS = new Set([
  'third-party',
  '3p',
  'first-party',
  '1p',
  'script',
  'image',
  'stylesheet',
  'css',
  'xmlhttprequest',
  'xhr',
  'subdocument',
  'frame',
  'media',
  'font',
  'object',
  'other',
  'ping',
  'websocket',
  'popup',
  'all',
  'domain',
  'from',
  'to',
  'denyallow',
  'important',
  'document',
  'doc',
  'elemhide',
  'ehide',
  'generichide',
  'ghide',
  'specifichide',
  'shide',
  'match-case',
  'removeparam',
]);

// AdGuard 内容拦截模块需同步收录的反隐藏例外修饰符
const ELEMHIDE_EXCEPTION_MODIFIERS = new Set([
  'elemhide',
  'generichide',
  'specifichide',
  'jsinject',
  'document',
]);

// uBO 不兼容的 AdGuard 专属网络修饰符
const ADG_ONLY_NET_MODIFIERS = new Set([
  'replace',
  'stealth',
  'jsinject',
  'urlblock',
  'content',
  'extension',
  'app',
  'cookie',
  'network',
  'hls',
  'jsonprune',
]);

// uBO 受信任来源专属网络修饰符（第三方订阅会被标红报错）
const UBO_TRUSTED_ONLY_NET_MODIFIERS = new Set([
  'replace',
  'uritransform',
  'urlskip',
]);

// AdGuard 不兼容的 uBO 专属网络修饰符
const UBO_ONLY_NET_MODIFIERS = new Set([
  '1p',
  '3p',
  'strict1p',
  'strict3p',
  'inline-script',
  'inline-font',
  'ghide',
  'ehide',
  'shide',
  'redirect-rule',
  'uritransform',
  'urlskip',
  'from',
  'to',
  'method',
  'reason',
  'all',
]);

// Lite 端不支持的扩展 CSS / 过程式伪类特征
const EXTENDED_CSS_RE = /(?::(?:has|has-text|contains|matches-css|matches-path|matches-attr|matches-prop|xpath|upward|nth-ancestor|remove|remove-attr|remove-class|style|watch-attr|min-text-length|others|-abp-[a-z-]+)\(|:remove\(\)|\[-ext-)/i;

// AdGuard 不兼容的 uBO 专属元素伪类特征
const UBO_ONLY_COSMETIC_RE = /(?::(?:matches-path|matches-attr|matches-prop|min-text-length|watch-attr|others|remove-attr|remove-class|style)\(|:remove\(\))/i;

function safeParseRule(line, cache) {
  if (cache?.has(line)) return cache.get(line);
  let node = null;
  try {
    node = RuleParser.parse(line);
  } catch {
    node = null;
  }
  cache?.set(line, node);
  return node;
}

function getModifierNodes(networkNode) {
  return networkNode.modifiers?.children ?? [];
}

function getModifierNames(networkNode) {
  return getModifierNodes(networkNode).map((m) => (m.name?.value ?? '').toLowerCase());
}

function extractPureDomainFromAst(networkNode) {
  if (getModifierNames(networkNode).length > 0) return null;
  const pattern = networkNode.pattern?.value ?? '';
  const match = pattern.match(PURE_BLOCK_RE);
  if (!match) return null;
  const domain = match[1].toLowerCase();
  return isValidDomain(domain) ? domain : null;
}

function extractCosmeticBodyText(cosmeticNode, generatedText = '') {
  const sep = cosmeticNode.separator?.value ?? '';
  if (sep && generatedText) {
    const idx = generatedText.indexOf(sep);
    if (idx !== -1) return generatedText.slice(idx + sep.length);
  }
  return cosmeticNode.body?.selectorList?.value ?? cosmeticNode.body?.value ?? '';
}

function isLiteCompatibleNetwork(networkNode) {
  const pattern = networkNode.pattern?.value ?? '';
  if (pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) return false;
  return getModifierNames(networkNode).every((name) => LITE_ALLOWED_MODIFIERS.has(name));
}

function isUboCompatibleNetwork(networkNode) {
  return !getModifierNames(networkNode).some(
    (name) => ADG_ONLY_NET_MODIFIERS.has(name) || UBO_TRUSTED_ONLY_NET_MODIFIERS.has(name),
  );
}

function isUbolCompatibleNetwork(networkNode) {
  const pattern = networkNode.pattern?.value ?? '';
  // MV3 DNR 正则配额极小且限制 RE2 语法，外部增量表跳过正则网络规则
  if (pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) return false;

  for (const mod of getModifierNodes(networkNode)) {
    const name = (mod.name?.value ?? '').toLowerCase();
    if (!UBOL_ALLOWED_MODIFIERS.has(name)) return false;
    // DNR queryTransform 不支持正则型 removeparam=/.../
    if (name === 'removeparam') {
      const val = mod.value?.value ?? '';
      if (val.startsWith('/') || val.startsWith('~/')) return false;
    }
  }
  return true;
}

function isAdgCompatibleNetwork(networkNode) {
  return !getModifierNames(networkNode).some((name) => UBO_ONLY_NET_MODIFIERS.has(name));
}

function isLiteCompatibleCosmetic(cosmeticNode, generatedText) {
  if (cosmeticNode.type !== CosmeticRuleType.ElementHidingRule) return false;
  const sep = cosmeticNode.separator?.value ?? '';
  if (sep !== '##' && sep !== '#@#') return false;
  const body = extractCosmeticBodyText(cosmeticNode, generatedText);
  if (!body || body.startsWith('+js(') || body.startsWith('^')) return false;
  return !EXTENDED_CSS_RE.test(body);
}

function isUboCompatibleCosmetic(cosmeticNode, generatedText) {
  const sep = cosmeticNode.separator?.value ?? '';
  if (sep.includes('%') || sep.includes('$')) return false;
  if (cosmeticNode.syntax === AdblockSyntax.Adg && cosmeticNode.type === CosmeticRuleType.ScriptletInjectionRule) {
    return false;
  }
  const body = extractCosmeticBodyText(cosmeticNode, generatedText);
  if (TRUSTED_SCRIPTLET_RE.test(body)) return false;
  return true;
}

function isUbolCompatibleCosmetic(cosmeticNode, generatedText) {
  if (!isUboCompatibleCosmetic(cosmeticNode, generatedText)) return false;
  const body = extractCosmeticBodyText(cosmeticNode, generatedText);
  // Chromium MV3 不支持 Firefox 专属 HTML 过滤语法 (##^ / #@#^)
  if (body.startsWith('^')) return false;
  return true;
}

function isAdgCompatibleCosmetic(cosmeticNode, generatedText) {
  const sep = cosmeticNode.separator?.value ?? '';
  const body = extractCosmeticBodyText(cosmeticNode, generatedText);
  if (sep === '##' || sep === '#@#') {
    if (body.startsWith('+js(') || body.startsWith('^')) return false;
    if (UBO_ONLY_COSMETIC_RE.test(body)) return false;
  }
  return true;
}

function isCompatible(item, text, target) {
  if (item.category === RuleCategory.Network) {
    if (target === 'adg') return isAdgCompatibleNetwork(item);
    if (target === 'ubo') return isUboCompatibleNetwork(item);
    if (target === 'ubol') return isUbolCompatibleNetwork(item);
    if (target === 'lite') return isLiteCompatibleNetwork(item);
    return false;
  }
  if (item.category === RuleCategory.Cosmetic) {
    if (target === 'adg') return isAdgCompatibleCosmetic(item, text);
    if (target === 'ubo') return isUboCompatibleCosmetic(item, text);
    if (target === 'ubol') return isUbolCompatibleCosmetic(item, text);
    if (target === 'lite') return isLiteCompatibleCosmetic(item, text);
    return false;
  }
  return false;
}

function convertAndValidate(node, target) {
  let resultNodes = [node];
  try {
    if (target === 'adg' && typeof RuleConverter?.convertToAdg === 'function') {
      const res = RuleConverter.convertToAdg(node);
      if (Array.isArray(res?.result) && res.result.length > 0) {
        resultNodes = res.result;
      }
    } else if ((target === 'ubo' || target === 'ubol') && typeof RuleConverter?.convertToUbo === 'function') {
      const res = RuleConverter.convertToUbo(node);
      if (Array.isArray(res?.result) && res.result.length > 0) {
        resultNodes = res.result;
      }
    }
  } catch {
    return [];
  }

  const valid = [];
  for (const item of resultNodes) {
    let text;
    try {
      text = RuleGenerator.generate(item);
    } catch {
      continue;
    }
    if (isCompatible(item, text, target)) {
      valid.push({ node: item, text });
    }
  }
  return valid;
}

/**
 * 预扫描 allow 与 static，提取全局白名单纯域名、$badfilter 域名与本地自定义纯域名
 */
export function prescanStaticAndAllow(allowFiles, staticContent) {
  const allowDomains = new Set();
  const staticDnsDomains = new Set();
  const badfilterDomains = new Set();

  for (const file of allowFiles) {
    for (const line of preprocessLines(file.content, 'adguard')) {
      if (!line || line.startsWith('!')) continue;
      const allowMatch = line.match(PURE_ALLOW_RE);
      if (allowMatch && isValidDomain(allowMatch[1])) {
        allowDomains.add(allowMatch[1].toLowerCase());
        continue;
      }
      const badMatch = line.match(BADFILTER_RE);
      if (badMatch && isValidDomain(badMatch[1])) {
        badfilterDomains.add(badMatch[1].toLowerCase());
      }
    }
  }

  for (const line of preprocessLines(staticContent, 'adguard')) {
    if (!line || line.startsWith('!')) continue;
    const allowMatch = line.match(PURE_ALLOW_RE);
    if (allowMatch && isValidDomain(allowMatch[1])) {
      allowDomains.add(allowMatch[1].toLowerCase());
      continue;
    }
    const badMatch = line.match(BADFILTER_RE);
    if (badMatch && isValidDomain(badMatch[1])) {
      badfilterDomains.add(badMatch[1].toLowerCase());
      continue;
    }
    const blockMatch = line.match(PURE_BLOCK_RE);
    if (blockMatch && isValidDomain(blockMatch[1])) {
      staticDnsDomains.add(blockMatch[1].toLowerCase());
    }
  }

  return { allowDomains, staticDnsDomains, badfilterDomains };
}

export function compileBrowserArtifacts({
  downloaded,
  staticContent,
  dnsBlockedDomains,
  globalAllowDomains,
  globalBadfilterDomains = new Set(),
}) {
  const makeBucket = (includeDns = true) => ({
    rawDomains: new Set(includeDns ? dnsBlockedDomains : []),
    allowDomains: new Set(globalAllowDomains),
    badfilterDomains: new Set(globalBadfilterDomains),
    net: new Set(),
    elem: new Set(),
    allow: new Set(),
    elemAllow: new Set(),
  });

  const buckets = {
    ubo: makeBucket(true),
    adg: makeBucket(true),
    lite: makeBucket(true),
    // uBOL 增量列表始终不混入全局 DNS 域名，确保严控体量在 MV3 限额内
    ubol: makeBucket(false),
  };

  const stats = { fastPathDomains: 0, astParsed: 0, dropped: 0 };

  function ingestLine(line, target, sourceGroup, parseCache) {
    if (!line || line.startsWith('!') || line.startsWith('[')) return;
    const b = buckets[target];

    // 快路径 1：纯域名拦截 ||domain^
    const pureBlock = line.match(PURE_BLOCK_RE);
    if (pureBlock) {
      const d = pureBlock[1].toLowerCase();
      if (isValidDomain(d)) {
        b.rawDomains.add(d);
        stats.fastPathDomains += 1;
      } else {
        stats.dropped += 1;
      }
      return;
    }

    // 快路径 2：纯域名放行 @@||domain^
    const pureAllow = line.match(PURE_ALLOW_RE);
    if (pureAllow) {
      const d = pureAllow[1].toLowerCase();
      if (isValidDomain(d)) {
        b.allowDomains.add(d);
        stats.fastPathDomains += 1;
      } else {
        stats.dropped += 1;
      }
      return;
    }

    // 快路径 3：纯域名 $badfilter
    const pureBad = line.match(BADFILTER_RE);
    if (pureBad) {
      const d = pureBad[1].toLowerCase();
      if (isValidDomain(d)) {
        b.badfilterDomains.add(d);
        // Lite 和 uBOL 均在编译期完成消解，不向输出写入 $badfilter
        if (target !== 'lite' && target !== 'ubol') b.net.add(line);
        stats.fastPathDomains += 1;
      }
      return;
    }

    const node = safeParseRule(line, parseCache);
    if (!node || node.category === RuleCategory.Comment || node.category === RuleCategory.Empty) {
      stats.dropped += 1;
      return;
    }
    stats.astParsed += 1;

    const needsConvert =
      (target === 'adg' && sourceGroup !== 'adguard') ||
      ((target === 'ubo' || target === 'ubol') && sourceGroup !== 'ublock');

    let candidates;
    if (needsConvert) {
      candidates = convertAndValidate(node, target);
    } else {
      let text;
      try {
        text = RuleGenerator.generate(node);
      } catch {
        stats.dropped += 1;
        return;
      }
      candidates = isCompatible(node, text, target) ? [{ node, text }] : [];
    }

    if (candidates.length === 0) {
      stats.dropped += 1;
      return;
    }

    for (const { node: item, text } of candidates) {
      if (item.category === RuleCategory.Network) {
        const domain = extractPureDomainFromAst(item);
        if (item.exception) {
          if (domain) {
            b.allowDomains.add(domain);
          } else {
            b.allow.add(text);
            if (target === 'adg' && getModifierNames(item).some((m) => ELEMHIDE_EXCEPTION_MODIFIERS.has(m))) {
              b.elemAllow.add(text);
            }
          }
        } else if (domain) {
          b.rawDomains.add(domain);
        } else {
          b.net.add(text);
        }
      } else if (item.category === RuleCategory.Cosmetic) {
        b.elem.add(text);
      }
    }
  }

  const groupTargets = {
    ublock: ['ubo'],
    adguard: ['adg'],
    abp_pc: ['ubo'],
    abp_mobile: ['ubo', 'adg', 'lite'],
    allow: ['ubo', 'adg', 'lite'],
  };

  for (const [group, baseTargets] of Object.entries(groupTargets)) {
    for (const file of downloaded[group] ?? []) {
      if (!file?.content) continue;
      // 标记了 ubol: true 的源自动追加 ubol 编译目标，免去重复下载
      const targets = file.ubol ? [...baseTargets, 'ubol'] : baseTargets;
      const fileParseCache = new Map();
      for (const target of targets) {
        const envKey = target === 'adg' ? 'adguard' : target;
        for (const line of preprocessLines(file.content, envKey)) {
          ingestLine(line, target, group, fileParseCache);
        }
      }
      fileParseCache.clear();
    }
  }

  if (staticContent) {
    const staticCache = new Map();
    for (const target of ['ubo', 'adg', 'lite', 'ubol']) {
      const envKey = target === 'adg' ? 'adguard' : target;
      for (const line of preprocessLines(staticContent, envKey)) {
        ingestLine(line, target, 'static', staticCache);
      }
    }
    staticCache.clear();
  }

  function finalizeBucket(b) {
    const { blocked, neededExceptions } = buildFilteredDomainSet(
      b.rawDomains,
      b.allowDomains,
      b.badfilterDomains,
    );

    for (const ex of neededExceptions) {
      b.allow.add(ex);
    }

    return [
      ...blocked.map((d) => `||${d}^`),
      ...[...b.net].sort(),
      ...[...b.elem].sort(),
      ...[...b.allow].sort(),
    ];
  }

  return {
    filterRules: finalizeBucket(buckets.ubo),
    filterLiteRules: finalizeBucket(buckets.lite),
    filterUbolRules: finalizeBucket(buckets.ubol),
    adguardRules: finalizeBucket(buckets.adg),
    adguardElementRules: [
      ...[...buckets.adg.elem].sort(),
      ...[...buckets.adg.elemAllow].sort(),
    ],
    stats,
  };
}