import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { findAppDataDirs } from '../../scripts/context-engine.mjs';

const maxFileBytes = 8 * 1024 * 1024;
const fileTools = new Set([
  'write_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_to_file',
]);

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

function cleanPromptText(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw;
  const reqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch) text = reqMatch[1];
  else text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
  text = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return text;
}

function indexTranscript(filePath, conversationId, mtimeMs) {
  const raw = readFileSync(filePath, 'utf8');
  const prompts = [];
  const files = new Set();

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const typeUpper = String(entry.type || '').toUpperCase();
    if (typeUpper === 'USER_INPUT' && typeof entry.content === 'string') {
      const cleaned = cleanPromptText(entry.content);
      if (cleaned) prompts.push(cleaned);
    }
    if (Array.isArray(entry.tool_calls)) {
      for (const call of entry.tool_calls) {
        const tool = String(call?.name || '').toLowerCase().replace(/^(?:client:|mcp:[^:]+:|default_api:)+/, '');
        if (!fileTools.has(tool)) continue;
        const args = call?.args && typeof call.args === 'object' ? call.args : {};
        const p = unwrapArg(args.Path || args.TargetFile || args.path);
        if (p) files.add(p);
      }
    }
  }

  return {
    conversationId,
    title: (prompts[0] || conversationId).slice(0, 80),
    prompts,
    files: [...files],
    updatedAt: mtimeMs,
  };
}

function listTranscripts(appDataDirs, maxFiles) {
  const found = [];
  const seen = new Set();
  for (const root of appDataDirs) {
    const brainDir = join(root, 'brain');
    let entries = [];
    try {
      entries = readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const convId = entry.name;
      if (seen.has(convId)) continue;
      const candidate = join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const info = statSync(candidate);
        if (!info.isFile() || info.size > maxFileBytes) continue;
        seen.add(convId);
        found.push({ path: candidate, conversationId: convId, mtimeMs: info.mtimeMs, size: info.size });
      } catch {}
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, maxFiles);
}

function makeSnippet(text, needle) {
  const idx = text.toLowerCase().indexOf(needle);
  if (idx === -1) return text.slice(0, 120);
  const start = Math.max(0, idx - 32);
  const end = Math.min(text.length, idx + needle.length + 72);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return prefix + text.slice(start, end).trim() + suffix;
}

export function createTranscriptSearcher({ findDirs = findAppDataDirs, maxFiles = 40 } = {}) {
  const cache = new Map();

  function getIndexed(item) {
    const key = `${item.path}:${item.mtimeMs}:${item.size}`;
    const hit = cache.get(item.path);
    if (hit && hit.key === key) return hit.data;
    try {
      const data = indexTranscript(item.path, item.conversationId, item.mtimeMs);
      cache.set(item.path, { key, data });
      return data;
    } catch {
      return null;
    }
  }

  function search(query, { appDataDir, appDataDirs, limit = 8 } = {}) {
    const needle = String(query ?? '').trim().toLowerCase();
    if (needle.length < 2) return [];
    const roots = Array.isArray(appDataDirs) && appDataDirs.length
      ? appDataDirs
      : appDataDir
        ? [appDataDir]
        : findDirs();
    const candidates = listTranscripts(roots, maxFiles);
    const matches = [];

    for (const item of candidates) {
      const doc = getIndexed(item);
      if (!doc) continue;
      let snippet = '';
      const matchedPrompt = doc.prompts.find(p => p.toLowerCase().includes(needle));
      const matchedFiles = doc.files.filter(f => f.toLowerCase().includes(needle));

      if (matchedPrompt) snippet = makeSnippet(matchedPrompt, needle);
      else if (matchedFiles.length) snippet = `File: ${basename(matchedFiles[0])}`;
      else if (doc.conversationId.toLowerCase().includes(needle)) snippet = doc.title;
      else continue;

      matches.push({
        conversationId: doc.conversationId,
        title: doc.title,
        snippet,
        files: (matchedFiles.length ? matchedFiles : doc.files).slice(0, 3),
        updatedAt: doc.updatedAt,
      });
      if (matches.length >= limit) break;
    }

    return matches;
  }

  return { search };
}

export function searchTranscripts(query, options = {}) {
  const searcher = createTranscriptSearcher({ maxFiles: options.maxFiles });
  return searcher.search(query, options);
}
