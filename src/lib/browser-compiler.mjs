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

function getModifierNames(networkNode) {
  const children = networkNode.modifiers?.children ?? [];
  return children.map((m) => (m.name?.value ?? '').toLowerCase());
}

/**
 * 仅提取完全无修饰符的纯域名，防止静默丢弃 $important / $third-party 等修饰符语义
 */
function extractPureDomainFromAst(networkNode) {
  if (getModifierNames(networkNode).length > 0) return null;
  const pattern = networkNode.pattern?.value ?? '';
  const match = pattern.match(PURE_BLOCK_RE);
  if (!match) return null;
  const domain = match[1].toLowerCase();
  return isValidDomain(domain) ? domain : null;
}

function extractCosmeticBodyText(cosmeticNode, generatedText) {
  const sep = cosmeticNode.separator?.value ?? '';
  if (sep) {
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
  return !getModifierNames(networkNode).some((name) => ADG_ONLY_NET_MODIFIERS.has(name));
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

function isUboCompatibleCosmetic(cosmeticNode) {
  const sep = cosmeticNode.separator?.value ?? '';
  if (sep.includes('%') || sep.includes('$')) return false;
  if (cosmeticNode.syntax === AdblockSyntax.Adg && cosmeticNode.type === CosmeticRuleType.ScriptletInjectionRule) {
    return false;
  }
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

function convertAndValidate(node, target) {
  let resultNodes = [node];
  try {
    if (target === 'adg' && typeof RuleConverter?.convertToAdg === 'function') {
      const res = RuleConverter.convertToAdg(node);
      if (Array.isArray(res?.result) && res.result.length > 0) {
        resultNodes = res.result;
      }
    } else if (target === 'ubo' && typeof RuleConverter?.convertToUbo === 'function') {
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

    if (item.category === RuleCategory.Network) {
      if (target === 'adg' && !isAdgCompatibleNetwork(item)) continue;
      if (target === 'ubo' && !isUboCompatibleNetwork(item)) continue;
      if (target === 'lite' && !isLiteCompatibleNetwork(item)) continue;
      valid.push({ node: item, text });
    } else if (item.category === RuleCategory.Cosmetic) {
      if (target === 'adg' && !isAdgCompatibleCosmetic(item, text)) continue;
      if (target === 'ubo' && !isUboCompatibleCosmetic(item)) continue;
      if (target === 'lite' && !isLiteCompatibleCosmetic(item, text)) continue;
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
  // 每端维护独立的 rawDomains / allowDomains / badfilterDomains，防止单端白名单跨端污染
  const makeBucket = () => ({
    rawDomains: new Set(dnsBlockedDomains),
    allowDomains: new Set(globalAllowDomains),
    badfilterDomains: new Set(globalBadfilterDomains),
    net: new Set(),
    elem: new Set(),
    allow: new Set(),
    elemAllow: new Set(),
  });

  const buckets = {
    ubo: makeBucket(),
    adg: makeBucket(),
    lite: makeBucket(),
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
        if (target !== 'lite') b.net.add(line);
        stats.fastPathDomains += 1;
      }
      return;
    }

    // 复杂规则走 AGTree AST 解析与按需转换
    const node = safeParseRule(line, parseCache);
    if (!node || node.category === RuleCategory.Comment || node.category === RuleCategory.Empty) {
      stats.dropped += 1;
      return;
    }
    stats.astParsed += 1;

    // 原生同源不重复跑转换，跨源时执行 AST 转换与二次校验
    const needsConvert =
      (target === 'adg' && sourceGroup !== 'adguard') ||
      (target === 'ubo' && sourceGroup !== 'ublock');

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
      if (node.category === RuleCategory.Network) {
        const ok =
          (target === 'ubo' && isUboCompatibleNetwork(node)) ||
          (target === 'adg' && isAdgCompatibleNetwork(node)) ||
          (target === 'lite' && isLiteCompatibleNetwork(node));
        candidates = ok ? [{ node, text }] : [];
      } else if (node.category === RuleCategory.Cosmetic) {
        const ok =
          (target === 'ubo' && isUboCompatibleCosmetic(node)) ||
          (target === 'adg' && isAdgCompatibleCosmetic(node, text)) ||
          (target === 'lite' && isLiteCompatibleCosmetic(node, text));
        candidates = ok ? [{ node, text }] : [];
      } else {
        candidates = [];
      }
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

  const routeMap = [
    { group: 'ublock', targets: ['ubo'], contents: (downloaded.ublock ?? []).map((f) => f.content) },
    { group: 'adguard', targets: ['adg'], contents: (downloaded.adguard ?? []).map((f) => f.content) },
    { group: 'abp_pc', targets: ['ubo'], contents: (downloaded.abp_pc ?? []).map((f) => f.content) },
    { group: 'abp_mobile', targets: ['ubo', 'adg', 'lite'], contents: (downloaded.abp_mobile ?? []).map((f) => f.content) },
    { group: 'allow', targets: ['ubo', 'adg', 'lite'], contents: (downloaded.allow ?? []).map((f) => f.content) },
    { group: 'static', targets: ['ubo', 'adg', 'lite'], contents: [staticContent] },
  ];

  for (const { group, targets, contents } of routeMap) {
    for (const content of contents) {
      if (!content) continue;
      // 单文件级 AST 缓存：避免多目标共享同一份源文件时重复解析相同行，处理完立即释放内存
      const fileParseCache = new Map();
      for (const target of targets) {
        const envKey = target === 'adg' ? 'adguard' : target;
        const lines = preprocessLines(content, envKey);
        for (const line of lines) {
          ingestLine(line, target, group, fileParseCache);
        }
      }
      fileParseCache.clear();
    }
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
    adguardRules: finalizeBucket(buckets.adg),
    adguardElementRules: [
      ...[...buckets.adg.elem].sort(),
      ...[...buckets.adg.elemAllow].sort(),
    ],
    stats,
  };
}