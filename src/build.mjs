import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileBrowserArtifacts, prescanStaticAndAllow } from './lib/browser-compiler.mjs';
import { compileDnsArtifacts } from './lib/dns-compiler.mjs';
import { downloadAllSources } from './lib/downloader.mjs';
import { readPrevMetrics, verifyArtifacts } from './lib/guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config', 'sources.json');
const STATIC_PATH = path.join(ROOT, 'rules', 'mod', 'static.txt');
const TITLE_DIR = path.join(ROOT, 'rules', 'title');
const README_PATH = path.join(ROOT, 'README.md');
const CACHE_DIR = path.join(ROOT, '.cache', 'sources');
const DIST_DIR = path.join(ROOT, 'dist');

const RELEASE_BASE_URL = 'https://raw.githubusercontent.com/Luphraim/AdRules/release';

const ARTIFACT_META = [
  {
    file: 'adguard.txt',
    name: 'AdGuard',
    desc: '推荐用于移动端 AdGuard，含网络、元素与白名单综合规则，经 AST 自动转换。',
  },
  {
    file: 'filter.txt',
    name: 'AdKiller',
    desc: '推荐用于 PC 端浏览器（uBlock Origin、桌面端 AdGuard 等完整引擎）。',
  },
  {
    file: 'filter-lite.txt',
    name: 'AdKiller-Lite',
    desc: '推荐用于移动端轻量浏览器（Via、Vivaldi、X Browser、Alook 等），仅保留基础 CSS 与通用网络修饰符。',
  },
  {
    file: 'filter-ubol.txt',
    name: 'AdKiller-uBOL',
    desc: '专供 uBlock Origin Lite (MV3) 外部订阅的轻量中文增量规则，已剔除非受信任源语法与 MV2 修饰符。',
  },
  {
    file: 'adguard-dns.txt',
    name: 'AdGuard-DNS',
    desc: '推荐用于 AdGuard Home 及 AdGuard DNS 模块，AdBlock 语法，含子域名压缩与 `@@` 例外放行。',
  },
  {
    file: 'adguard-element.txt',
    name: 'AdGuard-Element',
    desc: '适用于 AdGuard 内容拦截模块，含元素隐藏、脚本注入及 `$elemhide` 例外，建议搭配 AdGuard-DNS 使用。',
  },
  {
    file: 'dns.txt',
    name: 'DNSFilter',
    desc: '纯域名格式，适用于仅支持域名列表的路由器 DNS / 代理分流工具。',
  },
  {
    file: 'hosts',
    name: 'Hosts',
    desc: '标准 `0.0.0.0` 格式，保留完整精确子域名，可直接替换系统 Hosts 文件。',
  },
];

function formatShanghaiTime() {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} (GMT+8)`;
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

async function readOptionalFile(filePath) {
  try {
    return await readFile(filePath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return '';
    throw err;
  }
}

async function writeArtifact(name, rules, versionStr) {
  const titleText = (await readOptionalFile(path.join(TITLE_DIR, name))).trimEnd();
  const commentPrefix = name === 'hosts' ? '#' : '!';
  const header = [
    ...(titleText ? [titleText, ''] : []),
    `${commentPrefix} Version: ${versionStr}`,
    `${commentPrefix} Total lines: ${rules.length}`,
  ].join('\n');

  const content = `${header}\n${rules.join('\n')}\n`;
  await writeFile(path.join(DIST_DIR, name), content, 'utf8');
  return Buffer.byteLength(content, 'utf8');
}

async function writeDistReadme({ versionStr, counts, sizes }) {
  const template = await readOptionalFile(README_PATH);
  if (!template) return;

  const rows = ARTIFACT_META.map((item) => {
    const count = (counts[item.file] ?? 0).toLocaleString('en-US');
    const size = formatSize(sizes[item.file] ?? 0);
    return `| **${item.name}** | ${item.desc} | ${count} | ${size} | [订阅](${RELEASE_BASE_URL}/${item.file}) |`;
  });

  const block = [
    '<!-- STATS:START -->',
    `> 最后更新时间：\`${versionStr}\``,
    '',
    '| 名称 | 适用场景与特点 | 规则数 | 文件大小 | 订阅链接 |',
    '| :--- | :--- | ---: | ---: | :---: |',
    ...rows,
    '<!-- STATS:END -->',
  ].join('\n');

  const anchorRe = /<!-- STATS:START -->[\s\S]*?<!-- STATS:END -->/;
  const output = anchorRe.test(template)
    ? template.replace(anchorRe, block)
    : `${template.trimEnd()}\n\n${block}\n`;

  await writeFile(path.join(DIST_DIR, 'README.md'), output, 'utf8');
}

async function writeStepSummary({ versionStr, counts, sizes, prevMetrics, failures, elapsed }) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;

  const rows = Object.entries(counts).map(([name, count]) => {
    const prev = prevMetrics?.counts?.[name];
    let delta = 'N/A';
    if (typeof prev === 'number') {
      const diff = count - prev;
      delta = diff >= 0 ? `+${diff}` : `${diff}`;
    }
    const size = formatSize(sizes[name] ?? 0);
    return `| \`${name}\` | ${count.toLocaleString('en-US')} | ${delta} | ${size} |`;
  });

  const md = [
    `### AdKiller 构建报告 (${versionStr})`,
    '',
    `耗时：**${elapsed}s** | 跳过非核心失败源：**${failures.length}**`,
    '',
    '| 产物 | 规则行数 | 较上次变化 | 文件大小 |',
    '| :--- | ---: | ---: | ---: |',
    ...rows,
    '',
  ].join('\n');

  await appendFile(summaryPath, md, 'utf8');
}

async function main() {
  const startedAt = Date.now();
  const useCache = process.env.USE_CACHE === '1';
  const config = JSON.parse(await readFile(CONFIG_PATH, 'utf8'));
  const staticContent = await readOptionalFile(STATIC_PATH);

  if (!useCache) {
    await rm(CACHE_DIR, { recursive: true, force: true });
  }
  await mkdir(DIST_DIR, { recursive: true });

  console.log(
    useCache
      ? '==> [1/4] 复用本地缓存并补全缺失上游源 (USE_CACHE=1)'
      : '==> [1/4] 并发下载上游规则源',
  );
  const { downloaded, failures } = await downloadAllSources(config, CACHE_DIR);

  console.log('==> [2/4] 编译 DNS 与 Hosts 层级产物');
  const { allowDomains, staticDnsDomains, badfilterDomains } = prescanStaticAndAllow(
    downloaded.allow,
    staticContent,
  );
  const dnsResult = await compileDnsArtifacts({
    dnsSources: downloaded.dns,
    hostsSources: downloaded.hosts,
    staticDnsDomains,
    allowDomains,
    badfilterDomains,
    cacheDir: CACHE_DIR,
  });

  console.log('==> [3/4] 使用 @adguard/agtree 编译浏览器三端产物');
  const injectDns = Boolean(config.settings?.injectDnsToBrowser);
  const browserResult = compileBrowserArtifacts({
    downloaded,
    staticContent,
    dnsBlockedDomains: injectDns ? dnsResult.blockedDomainsSet : new Set(),
    globalAllowDomains: dnsResult.effectiveAllow,
    globalBadfilterDomains: dnsResult.effectiveBadfilter,
  });

  const artifacts = {
    'filter.txt': browserResult.filterRules,
    'filter-lite.txt': browserResult.filterLiteRules,
    'filter-ubol.txt': browserResult.filterUbolRules,
    'adguard.txt': browserResult.adguardRules,
    'adguard-element.txt': browserResult.adguardElementRules,
    'adguard-dns.txt': dnsResult.adguardDnsRules,
    'dns.txt': dnsResult.dnsPlainDomains,
    hosts: dnsResult.hostsRules,
  };

  const counts = Object.fromEntries(
    Object.entries(artifacts).map(([name, list]) => [name, list.length]),
  );

  console.log('==> [4/4] 执行发布熔断校验并写出产物');
  const prevMetricsPath = process.env.PREV_METRICS_PATH || path.join(DIST_DIR, 'metrics.json');
  const prevMetrics = await readPrevMetrics(prevMetricsPath);
  verifyArtifacts(counts, config.settings, prevMetrics);

  const versionStr = formatShanghaiTime();
  const sizes = {};
  for (const [name, rules] of Object.entries(artifacts)) {
    sizes[name] = await writeArtifact(name, rules, versionStr);
  }

  await writeDistReadme({ versionStr, counts, sizes });

  await writeFile(
    path.join(DIST_DIR, 'metrics.json'),
    JSON.stringify({ updatedAt: versionStr, counts, sizes, agtreeStats: browserResult.stats }, null, 2),
    'utf8',
  );

  if (!useCache) {
    await rm(CACHE_DIR, { recursive: true, force: true });
  }

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  await writeStepSummary({ versionStr, counts, sizes, prevMetrics, failures, elapsed });

  console.log('\n===== ADKILLER BUILD DONE =====');
  for (const [name, count] of Object.entries(counts)) {
    console.log(`  ${name.padEnd(20)}: ${String(count).padStart(7)} (${formatSize(sizes[name])})`);
  }
  console.log(`  elapsed             : ${elapsed}s`);
}

main().catch((err) => {
  console.error(`\n[FATAL] ${err.message}`);
  process.exit(1);
});