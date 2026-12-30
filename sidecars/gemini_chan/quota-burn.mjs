import { readJson, writeJson } from '../../scripts/runtime-paths.mjs';

const defaultMaxSamples = 48;
const defaultMaxAgeMs = 12 * 60 * 60_000;
const minElapsedMs = 60_000;
const minDrop = 0.005;
const refillJump = 0.05;
const sampleIntervalMs = 60_000;
const lowFractionThreshold = 0.2;
const lowEtaMs = 45 * 60_000;

export function formatBurnEta(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  if (totalMinutes >= 24 * 60) {
    const days = Math.floor(totalMinutes / (24 * 60));
    const hours = Math.round((totalMinutes % (24 * 60)) / 60);
    return hours > 0 ? `~${days}d ${hours}h left` : `~${days}d left`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `~${minutes}m left`;
  return minutes > 0 ? `~${hours}h ${minutes}m left` : `~${hours}h left`;
}

export function estimateBurn(samples, pool, now = Date.now(), windowMs = 3 * 3600_000) {
  if (!pool || !Number.isFinite(pool.fraction) || pool.fraction <= 0) return null;
  if (!Array.isArray(samples) || !samples.length) return null;

  const cutoff = now - windowMs;
  const reset = pool.resetTime ?? null;
  let baseline = null;

  for (const sample of samples) {
    if (!sample || !Number.isFinite(sample.at) || !Number.isFinite(sample.fraction)) continue;
    if (sample.at < cutoff || sample.at > now) continue;
    if (reset && sample.resetTime && sample.resetTime !== reset) continue;
    if (now - sample.at < minElapsedMs) continue;
    if (sample.fraction - pool.fraction < minDrop) continue;
    baseline = sample;
    break;
  }

  if (!baseline) return null;
  const elapsedHours = (now - baseline.at) / 3600_000;
  const drop = baseline.fraction - pool.fraction;
  const ratePerHour = drop / elapsedHours;
  if (!Number.isFinite(ratePerHour) || ratePerHour <= 0) return null;

  const etaMs = (pool.fraction / ratePerHour) * 3600_000;
  if (!Number.isFinite(etaMs) || etaMs <= 0) return null;
  return {
    ratePerHour,
    etaMs,
    etaLabel: formatBurnEta(etaMs),
  };
}

export function shouldNudgeOpenCode(pool5h, burn) {
  if (!pool5h || !Number.isFinite(pool5h.fraction)) return false;
  if (pool5h.fraction <= lowFractionThreshold) return true;
  return Boolean(burn && Number.isFinite(burn.etaMs) && burn.etaMs > 0 && burn.etaMs < lowEtaMs);
}

function collectPools(quota) {
  const result = {};
  if (!quota || typeof quota !== 'object') return result;
  const windows = quota.windows;
  if (windows && typeof windows === 'object') {
    for (const [id, pool] of Object.entries(windows)) {
      if (pool && Number.isFinite(pool.fraction)) result[id] = pool;
    }
  }
  return result;
}

export function createQuotaBurnTracker({
  historyPath,
  maxSamples = defaultMaxSamples,
  maxAgeMs = defaultMaxAgeMs,
} = {}) {
  let history = {};
  if (historyPath) {
    try {
      const stored = readJson(historyPath);
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        history = stored;
      }
    } catch {}
  }

  function persist() {
    if (!historyPath) return;
    try {
      writeJson(historyPath, history);
    } catch {}
  }

  function record(quota, now = Date.now()) {
    if (!quota?.available) return;
    const pools = collectPools(quota);
    let changed = false;

    for (const [id, pool] of Object.entries(pools)) {
      const resetTime = pool.resetTime ?? null;
      const existing = Array.isArray(history[id]) ? history[id] : [];
      const last = existing.at(-1);
      const resetChanged = last && resetTime && last.resetTime && last.resetTime !== resetTime;
      const jumpedUp = last && Number.isFinite(last.fraction) && pool.fraction - last.fraction > refillJump;
      const kept = resetChanged || jumpedUp
        ? []
        : existing.filter(s => s && Number.isFinite(s.at) && now - s.at <= maxAgeMs);

      const shouldAppend = !last || resetChanged || jumpedUp ||
        Math.abs(last.fraction - pool.fraction) > 0.0001 ||
        now - last.at >= sampleIntervalMs;

      if (shouldAppend) {
        kept.push({ at: now, fraction: pool.fraction, resetTime });
        history[id] = kept.slice(-maxSamples);
        changed = true;
      } else if (kept.length !== existing.length) {
        history[id] = kept.slice(-maxSamples);
        changed = true;
      }
    }

    if (changed) persist();
  }

  function estimate(poolId, pool, now = Date.now()) {
    const windowMs = String(poolId).endsWith(':weekly') ? 24 * 3600_000 : 3 * 3600_000;
    return estimateBurn(history[poolId], pool, now, windowMs);
  }

  return { record, estimate };
}
