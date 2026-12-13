import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatError(err, signal) {
  if (signal?.aborted && signal.reason) {
    return signal.reason instanceof Error ? signal.reason.message : String(signal.reason);
  }
  const base = err?.message || String(err);
  if (err?.cause) {
    const code = err.cause.code ? `${err.cause.code}: ` : '';
    const msg = err.cause.message || String(err.cause);
    return `${base} (${code}${msg})`;
  }
  return base;
}

function deriveFallbackUrl(url) {
  const m = url.match(
    /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/(?:refs\/heads\/)?([^/]+)\/(.+)$/,
  );
  if (!m) return null;
  return `https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}`;
}

function getCacheFilePath(cacheDir, task) {
  const safeName = task.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const urlHash = createHash('sha1').update(task.url).digest('hex').slice(0, 8);
  return path.join(cacheDir, `${task.group}-${safeName}-${urlHash}.txt`);
}

async function fetchStreamWithIdleTimeout(url, { idleTimeoutMs, maxTotalMs }) {
  const controller = new AbortController();
  let idleTimer = null;

  const armIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      controller.abort(new Error(`idle timeout (${idleTimeoutMs}ms)`));
    }, idleTimeoutMs);
  };

  const totalTimer = setTimeout(() => {
    controller.abort(new Error(`total timeout (${maxTotalMs}ms)`));
  }, maxTotalMs);

  armIdleTimer();

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'AdKiller-Builder/2.0 (+https://github.com/Luphraim/AdRules)' },
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }

    armIdleTimer();

    let buffer;
    if (res.body) {
      const chunks = [];
      for await (const chunk of res.body) {
        armIdleTimer();
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      buffer = Buffer.concat(chunks);
    } else {
      buffer = Buffer.from(await res.arrayBuffer());
    }

    const text = buffer.toString('utf8');
    if (!text.trim()) {
      throw new Error('Empty response body');
    }
    return { text, bytes: buffer.length };
  } catch (err) {
    throw new Error(formatError(err, controller.signal));
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(totalTimer);
  }
}

async function fetchWithRetry(urls, { retries, idleTimeoutMs, maxTotalMs }) {
  let lastError;
  for (let uIdx = 0; uIdx < urls.length; uIdx++) {
    const url = urls[uIdx];
    const maxAttempts = uIdx === 0 ? retries : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const result = await fetchStreamWithIdleTimeout(url, { idleTimeoutMs, maxTotalMs });
        return { ...result, usedFallback: uIdx > 0 };
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts) {
          const delay = 1500 * attempt + Math.floor(Math.random() * 800);
          await sleep(delay);
        }
      }
    }
  }
  throw lastError;
}

export async function downloadAllSources(config, cacheDir) {
  await mkdir(cacheDir, { recursive: true });
  const settings = config.settings ?? {};
  const useCache = process.env.USE_CACHE === '1';
  const concurrency = Number(process.env.DOWNLOAD_CONCURRENCY) || settings.concurrency || 4;
  const retries = settings.retries ?? 3;
  const idleTimeoutMs = settings.idleTimeoutMs ?? settings.timeoutMs ?? 30000;
  const maxTotalMs = settings.maxTotalMs ?? 180000;
  const maxNonRequiredFailures = settings.maxNonRequiredFailures ?? 2;

  const tasks = [];
  for (const [group, items] of Object.entries(config.groups)) {
    for (const item of items) {
      tasks.push({ ...item, group });
    }
  }

  const downloaded = Object.fromEntries(
    Object.keys(config.groups).map((g) => [g, []]),
  );
  const failures = [];
  let cacheHits = 0;

  let cursor = 0;
  async function worker() {
    while (cursor < tasks.length) {
      const task = tasks[cursor++];
      const filePath = getCacheFilePath(cacheDir, task);

      // USE_CACHE=1 时优先复用本地缓存，缺失则自动回落至网络下载并写入缓存
      if (useCache) {
        try {
          const cached = await readFile(filePath, 'utf8');
          if (cached.trim()) {
            downloaded[task.group].push({ ...task, filePath, content: cached });
            cacheHits += 1;
            const bytes = Buffer.byteLength(cached, 'utf8');
            console.log(`  [CACHE] [${task.group}] ${task.name} (${formatBytes(bytes)})`);
            continue;
          }
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err;
        }
      }

      const candidateUrls = [task.url];
      const fallback = task.fallbackUrl || deriveFallbackUrl(task.url);
      if (fallback) candidateUrls.push(fallback);

      const start = Date.now();
      try {
        const { text, bytes, usedFallback } = await fetchWithRetry(candidateUrls, {
          retries,
          idleTimeoutMs,
          maxTotalMs,
        });
        await writeFile(filePath, text, 'utf8');
        downloaded[task.group].push({ ...task, filePath, content: text });
        const sec = ((Date.now() - start) / 1000).toFixed(1);
        const tag = usedFallback ? ' [CDN]' : '';
        console.log(`  [OK]    [${task.group}] ${task.name} (${formatBytes(bytes)}, ${sec}s)${tag}`);
      } catch (err) {
        failures.push({ ...task, error: err.message });
        console.error(`  [FAIL]  [${task.group}] ${task.name}: ${err.message}`);
      }
    }
  }

  const workerCount = Math.min(concurrency, Math.max(tasks.length, 1));
  await Promise.all(Array.from({ length: workerCount }, worker));

  if (useCache) {
    console.log(`  ==> 缓存命中: ${cacheHits}/${tasks.length}`);
  }

  const requiredFailures = failures.filter((f) => f.required);
  if (requiredFailures.length > 0) {
    const names = requiredFailures.map((f) => `${f.group}/${f.name}`).join(', ');
    throw new Error(`核心上游源下载失败，触发熔断: ${names}`);
  }
  if (failures.length > maxNonRequiredFailures) {
    throw new Error(
      `非核心上游源失败数 (${failures.length}) 超过阈值 (${maxNonRequiredFailures})，触发熔断`,
    );
  }

  return { downloaded, failures };
}