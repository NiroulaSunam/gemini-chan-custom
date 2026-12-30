import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const defaultDbPath = join(homedir(), '.local', 'share', 'opencode', 'opencode.db');
const weekMs = 7 * 24 * 60 * 60_000;

function emptyBucket() {
  return { geminiUsd: 0, deepseekUsd: 0, otherUsd: 0, totalUsd: 0, calls: 0, totalTokens: 0 };
}

function classifyProvider(providerId, modelId) {
  const p = String(providerId ?? '');
  const m = String(modelId ?? '');
  if (/^(?:google|gemini)/i.test(p) || /gemini/i.test(m)) return 'gemini';
  if (/deepseek/i.test(p) || /deepseek/i.test(m)) return 'deepseek';
  return 'other';
}

function addRow(bucket, kind, cost, tokens) {
  bucket.calls += 1;
  bucket.totalTokens += tokens;
  bucket.totalUsd += cost;
  if (kind === 'gemini') bucket.geminiUsd += cost;
  else if (kind === 'deepseek') bucket.deepseekUsd += cost;
  else bucket.otherUsd += cost;
}

export function readOpenCodeUsage(dbPath = defaultDbPath, now = Date.now()) {
  if (!dbPath || !existsSync(dbPath)) return { available: false };
  let db;
  try {
    const current = new Date(now);
    const monthStartMs = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 1);
    const weekStartMs = now - weekMs;
    const sinceMs = Math.min(monthStartMs, weekStartMs);

    db = new DatabaseSync(dbPath, { readOnly: true });
    // Read only aggregate token/cost metadata from assistant messages; never touch credential tables.
    const rows = db.prepare(`
      SELECT time_created AS createdAt,
             json_extract(data, '$.providerID') AS providerId,
             json_extract(data, '$.modelID') AS modelId,
             COALESCE(CAST(json_extract(data, '$.cost') AS REAL), 0) AS cost,
             COALESCE(CAST(json_extract(data, '$.tokens.total') AS INTEGER), 0) AS totalTokens
      FROM message
      WHERE json_extract(data, '$.role') = 'assistant'
        AND time_created >= ?
    `).all(sinceMs);

    const month = emptyBucket();
    const week = emptyBucket();

    for (const row of rows) {
      const createdAt = Number(row.createdAt ?? 0);
      const cost = Number.isFinite(Number(row.cost)) ? Math.max(0, Number(row.cost)) : 0;
      const tokens = Number.isFinite(Number(row.totalTokens)) ? Math.max(0, Number(row.totalTokens)) : 0;
      const kind = classifyProvider(row.providerId, row.modelId);
      if (createdAt >= monthStartMs) addRow(month, kind, cost, tokens);
      if (createdAt >= weekStartMs) addRow(week, kind, cost, tokens);
    }

    return { available: true, month, week };
  } catch {
    return { available: false };
  } finally {
    try { db?.close(); } catch {}
  }
}

export function createOpenCodeUsageReader({ dbPath = defaultDbPath, ttlMs = 15_000 } = {}) {
  let cacheKey = '';
  let cachedAt = 0;
  let cached = { available: false };

  return {
    read(now = Date.now()) {
      if (!dbPath || !existsSync(dbPath)) {
        cacheKey = '';
        cached = { available: false };
        return cached;
      }
      try {
        const info = statSync(dbPath);
        const key = `${info.mtimeMs}:${info.size}`;
        if (key === cacheKey && now - cachedAt < ttlMs) return cached;
        cached = readOpenCodeUsage(dbPath, now);
        cacheKey = key;
        cachedAt = now;
        return cached;
      } catch {
        return { available: false };
      }
    },
  };
}
