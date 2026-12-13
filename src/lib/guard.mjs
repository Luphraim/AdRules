import { readFile } from 'node:fs/promises';

export async function readPrevMetrics(prevMetricsPath) {
  if (!prevMetricsPath) return null;
  try {
    return JSON.parse(await readFile(prevMetricsPath, 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw new Error(`历史指标文件解析失败 (${prevMetricsPath}): ${err.message}`);
  }
}

export function verifyArtifacts(currentCounts, settings, prevMetrics) {
  const errors = [];

  for (const [name, minCount] of Object.entries(settings.minLines ?? {})) {
    const actual = currentCounts[name] ?? 0;
    if (actual < minCount) {
      errors.push(`${name} 规则数 (${actual}) 低于最小安全下限 (${minCount})`);
    }
  }

  if (prevMetrics && process.env.FORCE_BUILD !== '1') {
    const maxDrop = settings.maxDropRatio ?? 0.25;
    for (const [name, prevCount] of Object.entries(prevMetrics.counts ?? {})) {
      const actual = currentCounts[name] ?? 0;
      if (prevCount > 0) {
        const dropRatio = (prevCount - actual) / prevCount;
        if (dropRatio > maxDrop) {
          errors.push(
            `${name} 规则数骤降 ${(dropRatio * 100).toFixed(1)}% (${prevCount} -> ${actual})，超过阈值 ${(maxDrop * 100).toFixed(0)}%`,
          );
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`产物熔断校验失败:\n  - ${errors.join('\n  - ')}`);
  }
}