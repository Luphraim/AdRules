const RESERVED_DOMAINS = new Set([
  'localhost',
  'localhost.localdomain',
  'local',
  'broadcasthost',
  'loopback',
  'ip6-localhost',
  'ip6-loopback',
  'ip6-localnet',
  'ip6-mcastprefix',
  'ip6-allnodes',
  'ip6-allrouters',
  'ip6-allhosts',
]);

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?)+$/i;

export function isValidDomain(d) {
  if (!d || d.length > 253) return false;
  const lower = d.toLowerCase();
  if (RESERVED_DOMAINS.has(lower)) return false;
  if (/^[0-9.]+$/.test(lower)) return false;
  return DOMAIN_RE.test(lower);
}

/**
 * 反转域名 Trie 树：
 * - add() 自动执行父子包含去重（已有父域时跳过子域，插入父域时裁剪子分支）
 * - covers() 判断目标域名或其任意父域是否被命中
 */
export class DomainTrie {
  constructor() {
    this.root = Object.create(null);
  }

  add(domain) {
    const labels = domain.toLowerCase().split('.').reverse();
    let node = this.root;
    for (const label of labels) {
      if (node.$end) return false;
      if (!node[label]) node[label] = Object.create(null);
      node = node[label];
    }
    for (const key of Object.keys(node)) {
      delete node[key];
    }
    node.$end = true;
    return true;
  }

  covers(domain) {
    const labels = domain.toLowerCase().split('.').reverse();
    let node = this.root;
    for (const label of labels) {
      if (node.$end) return true;
      node = node[label];
      if (!node) return false;
    }
    return Boolean(node.$end);
  }

  toSortedArray() {
    const result = [];
    const dfs = (node, parts) => {
      if (node.$end) {
        result.push([...parts].reverse().join('.'));
        return;
      }
      for (const label of Object.keys(node)) {
        parts.push(label);
        dfs(node[label], parts);
        parts.pop();
      }
    };
    dfs(this.root, []);
    return result.sort();
  }
}

/**
 * 安全构建“已应用白名单”的最简 Trie：
 * 先排除 allowDomains（以及 badfilterDomains）后再插入 Trie，
 * 避免父域名先吞掉子域名再被白名单剔除，且保证 trie.covers(allowDomain) 仅命中严格父域。
 */
export function buildFilteredDomainSet(rawBlockedDomains, allowDomains, badfilterDomains = new Set()) {
  const trie = new DomainTrie();
  for (const raw of rawBlockedDomains) {
    const d = raw.toLowerCase();
    if (!isValidDomain(d)) continue;
    if (allowDomains.has(d) || badfilterDomains.has(d)) continue;
    trie.add(d);
  }

  const blocked = trie.toSortedArray();
  const neededExceptions = [];
  for (const allow of [...allowDomains].sort()) {
    if (trie.covers(allow)) {
      neededExceptions.push(`@@||${allow}^`);
    }
  }

  return { trie, blocked, neededExceptions };
}