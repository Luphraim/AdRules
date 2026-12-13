import compile from '@adguard/hostlist-compiler';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildFilteredDomainSet, isValidDomain } from './domain-trie.mjs';

const PURE_BLOCK_RE = /^\|\|([a-z0-9._-]+)\^$/i;
const PURE_ALLOW_RE = /^@@\|\|([a-z0-9._-]+)\^$/i;
const BADFILTER_RE = /^\|\|([a-z0-9._-]+)\^\$badfilter$/i;
const HOSTS_LINE_RE = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+(.+)$/;

/**
 * 轻量精确提取 hosts 域名：
 * - 仅接受无修饰符的 ||domain^、纯域名行与 hosts 映射行
 * - 自动采集并消解 ||domain^$badfilter 与 @@||domain^
 * - 不做父子域名裁剪，保证无通配符的系统 hosts 完整拦截所有已知子域
 */
export async function extractExactHosts({
  dnsSources,
  hostsSources,
  staticDnsDomains,
  allowDomains,
  badfilterDomains,
}) {
  const candidates = new Set();
  const localAllow = new Set([...allowDomains].map((d) => d.toLowerCase()));
  const localBadfilter = new Set([...badfilterDomains].map((d) => d.toLowerCase()));

  for (const d of staticDnsDomains) {
    const lower = d.toLowerCase();
    if (isValidDomain(lower)) candidates.add(lower);
  }

  for (const src of dnsSources) {
    const content = src.content ?? (await readFile(src.filePath, 'utf8'));
    for (const raw of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('!') || line.startsWith('#')) continue;

      const allowMatch = line.match(PURE_ALLOW_RE);
      if (allowMatch) {
        const d = allowMatch[1].toLowerCase();
        if (isValidDomain(d)) localAllow.add(d);
        continue;
      }

      const badMatch = line.match(BADFILTER_RE);
      if (badMatch) {
        const d = badMatch[1].toLowerCase();
        if (isValidDomain(d)) localBadfilter.add(d);
        continue;
      }

      // 跳过含任意修饰符（如 $denyallow / $client / $dnsrewrite）的规则，防误杀
      if (line.includes('$') || line.startsWith('@@')) continue;

      const blockMatch = line.match(PURE_BLOCK_RE);
      const candidate = blockMatch ? blockMatch[1].toLowerCase() : line.toLowerCase();
      if (isValidDomain(candidate)) {
        candidates.add(candidate);
      }
    }
  }

  for (const src of hostsSources) {
    const content = src.content ?? (await readFile(src.filePath, 'utf8'));
    for (const raw of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const cleaned = raw.replace(/#.*$/, '').trim();
      const match = cleaned.match(HOSTS_LINE_RE);
      if (!match) continue;
      for (const token of match[1].split(/\s+/)) {
        const d = token.toLowerCase();
        if (isValidDomain(d)) candidates.add(d);
      }
    }
  }

  const exactDomains = [];
  for (const d of candidates) {
    if (!localAllow.has(d) && !localBadfilter.has(d)) {
      exactDomains.push(d);
    }
  }
  exactDomains.sort();

  return {
    hostsRules: exactDomains.map((d) => `0.0.0.0 ${d}`),
    discoveredAllow: localAllow,
    discoveredBadfilter: localBadfilter,
  };
}

export async function compileDnsArtifacts({
  dnsSources,
  hostsSources,
  staticDnsDomains,
  allowDomains,
  badfilterDomains,
  cacheDir,
}) {
  // 1) 先从原始源精确提取 hosts、额外白名单与 $badfilter
  const { hostsRules, discoveredAllow, discoveredBadfilter } = await extractExactHosts({
    dnsSources,
    hostsSources,
    staticDnsDomains,
    allowDomains,
    badfilterDomains,
  });

  // 2) 使用 @adguard/hostlist-compiler 做标准化校验与去重
  //    不在 hostlist-compiler 内直接 Compress，而是在归集完 allow/badfilter 后由 DomainTrie 统一裁剪，
  //    避免“父域先吞掉子域、随后父域又被白名单放行”导致子域漏拦。
  const compilerSources = [
    ...dnsSources.map((s) => ({
      name: s.name,
      source: s.filePath,
      type: s.type || 'adblock',
    })),
    ...hostsSources.map((s) => ({
      name: s.name,
      source: s.filePath,
      type: 'hosts',
    })),
  ];

  if (staticDnsDomains.size > 0) {
    const staticDnsPath = path.join(cacheDir, '_static-dns.txt');
    await writeFile(
      staticDnsPath,
      `${[...staticDnsDomains].map((d) => `||${d}^`).join('\n')}\n`,
      'utf8',
    );
    compilerSources.push({ name: 'static-dns', source: staticDnsPath, type: 'adblock' });
  }

  const compiledLines = await compile({
    name: 'AdKiller-DNS',
    sources: compilerSources,
    transformations: [
      'RemoveComments',
      'TrimLines',
      'RemoveEmptyLines',
      'ConvertToAscii',
      'Validate',
    ],
  });

  // Pass 1: 收集编译输出中的白名单、$badfilter、纯拦截域与特殊 DNS 规则
  const rawBlocked = new Set();
  const effectiveAllow = new Set(discoveredAllow);
  const effectiveBadfilter = new Set(discoveredBadfilter);
  const extraDnsRules = new Set();

  for (const raw of compiledLines) {
    const line = raw.trim();
    if (!line || line.startsWith('!')) continue;

    const allowMatch = line.match(PURE_ALLOW_RE);
    if (allowMatch) {
      const d = allowMatch[1].toLowerCase();
      if (isValidDomain(d)) effectiveAllow.add(d);
      continue;
    }

    const badMatch = line.match(BADFILTER_RE);
    if (badMatch) {
      const d = badMatch[1].toLowerCase();
      if (isValidDomain(d)) effectiveBadfilter.add(d);
      continue;
    }

    const blockMatch = line.match(PURE_BLOCK_RE);
    if (blockMatch) {
      const d = blockMatch[1].toLowerCase();
      if (isValidDomain(d)) rawBlocked.add(d);
      continue;
    }

    // hosts 源在未开启 Compress 时会输出 "0.0.0.0 domain"，兼容解析
    const hostsMatch = line.match(HOSTS_LINE_RE);
    if (hostsMatch) {
      for (const token of hostsMatch[1].split(/\s+/)) {
        const d = token.toLowerCase();
        if (isValidDomain(d)) rawBlocked.add(d);
      }
      continue;
    }

    extraDnsRules.add(line);
  }

  // Pass 2: 在排空白名单与 badfilter 后构建反转域名 Trie 并补回必要的子域 @@ 例外
  const { blocked, neededExceptions } = buildFilteredDomainSet(
    rawBlocked,
    effectiveAllow,
    effectiveBadfilter,
  );

  const adguardDnsRules = [
    ...blocked.map((d) => `||${d}^`),
    ...[...extraDnsRules].sort(),
    ...neededExceptions,
  ];

  return {
    adguardDnsRules,
    dnsPlainDomains: blocked,
    hostsRules,
    blockedDomainsSet: new Set(blocked),
    effectiveAllow,
    effectiveBadfilter,
  };
}