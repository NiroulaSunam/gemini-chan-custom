import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { findAppDataDirs } from '../../scripts/context-engine.mjs';

const FILE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_to_file',
]);

export function emptyHealth() {
  return {
    hookBlocks: { total: 0, bash: 0, secrets: 0, stop: 0, items: [] },
  };
}

function unwrapArg(value) {
  if (typeof value !== 'string') return value == null ? '' : String(value);
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {}
  }
  return trimmed;
}

function normalizeToolName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toLowerCase().replace(/^(?:client:|mcp:[^:]+:|default_api:)+/, '');
}

function locateTranscript(conversationId, appDataDir) {
  if (!conversationId) return null;
  const roots = appDataDir ? [appDataDir] : findAppDataDirs();
  for (const root of roots) {
    for (const filename of ['transcript.jsonl', 'transcript_full.jsonl']) {
      const candidate = join(root, 'brain', conversationId, '.system_generated', 'logs', filename);
      try {
        const info = statSync(candidate);
        if (info.isFile()) return { path: candidate, mtimeMs: info.mtimeMs, size: info.size };
      } catch {}
    }
  }
  return null;
}

function cleanHookReason(raw) {
  return String(raw || '')
    .replace(/^guard-(?:secrets|bash)\s*:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function parseTranscriptActivity(filePath) {
  const raw = readFileSync(filePath, 'utf8');
  const agents = [];
  const agentsByConv = new Map();
  const filesByPath = new Map();
  const health = emptyHealth();
  let lastStepAt = 0;

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }

    const createdAt = entry.created_at ? Date.parse(entry.created_at) : 0;
    if (Number.isFinite(createdAt) && createdAt > lastStepAt) lastStepAt = createdAt;

    if (Array.isArray(entry.tool_calls)) {
      for (const call of entry.tool_calls) {
        const tool = normalizeToolName(call?.name);
        const args = call?.args && typeof call.args === 'object' ? call.args : {};

        if (tool === 'invoke_subagent') {
          const role = unwrapArg(args.Role || args.role) || unwrapArg(args.TypeName || args.type_name) || 'Subagent';
          const typeName = unwrapArg(args.TypeName || args.type_name) || 'subagent';
          const model = unwrapArg(args.Model || args.model) || 'inherit';
          const prompt = unwrapArg(args.Prompt || args.prompt).replace(/\s+/g, ' ').slice(0, 120);
          agents.push({
            id: `step:${entry.step_index ?? agents.length}:${agents.length}`,
            role,
            typeName,
            model,
            prompt,
            status: 'working',
            startedAt: createdAt || Date.now(),
            stepIndex: entry.step_index ?? null,
          });
        } else if (FILE_TOOLS.has(tool)) {
          const filePathArg = unwrapArg(args.Path || args.TargetFile || args.path);
          if (!filePathArg) continue;
          const existing = filesByPath.get(filePathArg);
          const action = tool === 'write_file' || tool === 'write_to_file' ? 'write' : 'edit';
          if (existing) {
            existing.edits += 1;
            existing.action = action;
            existing.lastAt = createdAt || existing.lastAt;
          } else {
            filesByPath.set(filePathArg, {
              path: filePathArg,
              name: basename(filePathArg),
              dir: basename(dirname(filePathArg)),
              action,
              edits: 1,
              lastAt: createdAt || Date.now(),
            });
          }
        }
      }
    }

    const text = typeof entry.content === 'string'
      ? entry.content
      : typeof entry.message === 'string'
        ? entry.message
        : typeof entry.output === 'string'
          ? entry.output
          : '';
    const typeUpper = String(entry.type || '').toUpperCase();
    const statusUpper = String(entry.status || '').toUpperCase();
    const isCommandOutput = text.includes('Command output:');

    // Hook block telemetry (guard-bash, guard-secrets, stop-check), ignoring command stdout echoes.
    if (!isCommandOutput && statusUpper !== 'DONE') {
      const preToolMatch = text.match(/Encountered error in (?:step|tool) execution:\s*tool call denied by pre-tool hook:\s*([^\n]+)/i);
      if (preToolMatch) {
        const rawReason = preToolMatch[1];
        const kind = /guard-secrets/i.test(rawReason) ? 'secrets' : 'bash';
        health.hookBlocks.total += 1;
        health.hookBlocks[kind] += 1;
        health.hookBlocks.items.push({ kind, reason: cleanHookReason(rawReason), at: createdAt || 0 });
      }
    }
    if (!isCommandOutput && (typeUpper === 'SYSTEM_MESSAGE' || text.startsWith('Stop hook blocked termination:'))) {
      const stopMatch = text.match(/(?:^|\n)Stop hook blocked termination:\s*([^\n]+)/);
      if (stopMatch) {
        health.hookBlocks.total += 1;
        health.hookBlocks.stop += 1;
        health.hookBlocks.items.push({ kind: 'stop', reason: cleanHookReason(stopMatch[1]), at: createdAt || 0 });
      }
    }

    // Track subagent completion from tool results or incoming subagent messages.
    if (typeUpper.includes('SUBAGENT') && (statusUpper === 'DONE' || statusUpper === 'ERROR')) {
      const target = [...agents].reverse().find(a => a.status === 'working');
      if (target) target.status = statusUpper === 'ERROR' ? 'error' : 'done';
    } else if (entry.sender_id && agentsByConv.has(entry.sender_id)) {
      agentsByConv.get(entry.sender_id).status = 'done';
    } else if (text && /conversationId["']?\s*[:=]\s*["']?([0-9a-f-]{8,})/i.test(text)) {
      const match = text.match(/conversationId["']?\s*[:=]\s*["']?([0-9a-f-]{8,})/i);
      const pending = [...agents].reverse().find(a => !a.conversationId);
      if (match && pending) {
        pending.conversationId = match[1];
        agentsByConv.set(match[1], pending);
      }
    }

    if (entry.source === 'USER' && typeUpper === 'USER_INPUT') {
      for (const a of agents) {
        if (a.status === 'working' && a.startedAt && createdAt && createdAt - a.startedAt > 1000) {
          a.status = 'done';
        }
      }
    }
  }

  health.hookBlocks.items = health.hookBlocks.items.slice(-10).reverse();

  const files = [...filesByPath.values()]
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, 20);

  return {
    agents: agents.slice(-12).reverse(),
    files,
    health,
    lastStepAt,
  };
}

export function createCompanionActivityReader() {
  let cacheKey = null;
  let cached = { agents: [], files: [], health: emptyHealth(), lastStepAt: 0 };

  return function readCompanionActivity({ conversationId, appDataDir, hook, activeCount = 0, now = Date.now() } = {}) {
    const file = locateTranscript(conversationId, appDataDir);
    if (!file) {
      return { agents: [], files: [], health: emptyHealth() };
    }

    const nextKey = `${file.path}:${file.mtimeMs}:${file.size}`;
    if (nextKey !== cacheKey) {
      try {
        cached = parseTranscriptActivity(file.path);
        cacheKey = nextKey;
      } catch {
        return { agents: [], files: [], health: emptyHealth() };
      }
    }

    const hookFresh = Boolean(hook?.updatedAt && now - hook.updatedAt < 45_000 && hook?.event !== 'Stop');
    const agents = cached.agents.map(agent => {
      if (agent.status !== 'working') return agent;
      const stale = !hookFresh && activeCount === 0 && now - file.mtimeMs > 45_000;
      return stale ? { ...agent, status: 'done' } : agent;
    });

    return {
      agents,
      files: cached.files,
      health: cached.health,
    };
  };
}
