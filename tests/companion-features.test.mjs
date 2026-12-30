import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createQuotaBurnTracker, estimateBurn, formatBurnEta, shouldNudgeOpenCode } from '../sidecars/gemini_chan/quota-burn.mjs';
import { readOpenCodeUsage } from '../sidecars/gemini_chan/opencode-usage.mjs';
import { createCompanionActivityReader } from '../sidecars/gemini_chan/companion-activity.mjs';
import { searchTranscripts } from '../sidecars/gemini_chan/transcript-search.mjs';

test('formatBurnEta formats minutes, hours, and days', () => {
  assert.equal(formatBurnEta(0), '');
  assert.equal(formatBurnEta(35 * 60_000), '~35m left');
  assert.equal(formatBurnEta(75 * 60_000), '~1h 15m left');
  assert.equal(formatBurnEta(2 * 3600_000), '~2h left');
  assert.equal(formatBurnEta(26 * 3600_000), '~1d 2h left');
});

test('quota-burn computes burn rate, clears history on refill, and nudges low 5h pool', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gc-burn-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const historyPath = join(dir, 'quota-history.json');
  const tracker = createQuotaBurnTracker({ historyPath });

  const t0 = 1_700_000_000_000;
  const reset1 = '2026-12-31T00:00:00Z';
  tracker.record({ available: true, windows: { 'gemini:5h': { fraction: 0.8, resetTime: reset1 } } }, t0);
  tracker.record({ available: true, windows: { 'gemini:5h': { fraction: 0.6, resetTime: reset1 } } }, t0 + 3600_000);

  const burn = tracker.estimate('gemini:5h', { fraction: 0.6, resetTime: reset1 }, t0 + 3600_000);
  assert.ok(burn);
  assert.equal(Math.round(burn.ratePerHour * 100) / 100, 0.2);
  assert.equal(burn.etaLabel, '~3h left');

  assert.equal(shouldNudgeOpenCode({ fraction: 0.6 }, burn), false);
  assert.equal(shouldNudgeOpenCode({ fraction: 0.19 }, null), true);
  assert.equal(shouldNudgeOpenCode({ fraction: 0.5 }, { etaMs: 30 * 60_000 }), true);

  // Refill jump clears prior samples so ETA isn't skewed.
  tracker.record({ available: true, windows: { 'gemini:5h': { fraction: 1.0, resetTime: reset1 } } }, t0 + 4000_000);
  assert.equal(tracker.estimate('gemini:5h', { fraction: 1.0, resetTime: reset1 }, t0 + 4000_000), null);

  assert.equal(estimateBurn([{ at: t0, fraction: 0.5, resetTime: reset1 }], { fraction: 0.5, resetTime: reset1 }, t0 + 3600_000), null);
});

test('readOpenCodeUsage aggregates month and 7d spend by provider and handles missing DB', t => {
  assert.deepEqual(readOpenCodeUsage('/nonexistent/opencode.db'), { available: false });

  const dir = mkdtempSync(join(tmpdir(), 'gc-oc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'opencode.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `);
  const insert = db.prepare('INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)');
  const now = Date.UTC(2026, 11, 20, 12, 0, 0);
  const twoDaysAgo = now - 2 * 86400_000;
  const twelveDaysAgo = now - 12 * 86400_000;
  const prevMonth = Date.UTC(2026, 10, 15, 12, 0, 0);

  insert.run('m1', 's1', twoDaysAgo, twoDaysAgo, JSON.stringify({ role: 'assistant', providerID: 'google', modelID: 'gemini-4-neon', cost: 1.25, tokens: { total: 1000 } }));
  insert.run('m2', 's1', twoDaysAgo, twoDaysAgo, JSON.stringify({ role: 'assistant', providerID: 'deepseek', modelID: 'deepseek-flash', cost: 0.4, tokens: { total: 2000 } }));
  insert.run('m3', 's1', twelveDaysAgo, twelveDaysAgo, JSON.stringify({ role: 'assistant', providerID: 'opencode', modelID: 'nemotron-free', cost: 0.1, tokens: { total: 500 } }));
  insert.run('m4', 's1', prevMonth, prevMonth, JSON.stringify({ role: 'assistant', providerID: 'google', modelID: 'gemini-4-neon', cost: 9.0, tokens: { total: 9000 } }));
  insert.run('m5', 's1', twoDaysAgo, twoDaysAgo, JSON.stringify({ role: 'user', providerID: 'google', cost: 5.0 }));
  db.close();

  const usage = readOpenCodeUsage(dbPath, now);
  assert.equal(usage.available, true);
  assert.equal(Math.round(usage.week.geminiUsd * 100), 125);
  assert.equal(Math.round(usage.week.deepseekUsd * 100), 40);
  assert.equal(usage.week.calls, 2);
  assert.equal(Math.round(usage.month.geminiUsd * 100), 125);
  assert.equal(Math.round(usage.month.deepseekUsd * 100), 40);
  assert.equal(Math.round(usage.month.otherUsd * 100), 10);
  assert.equal(usage.month.calls, 3);
  assert.equal(usage.month.totalTokens, 3500);
});

test('companion-activity captures real hook blocks with reasons and ignores command output echoes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gc-health-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const convId = 'conv-health-1';
  const logDir = join(dir, 'brain', convId, '.system_generated', 'logs');
  mkdirSync(logDir, { recursive: true });
  const lines = [
    { type: 'USER_INPUT', source: 'USER', content: 'run checks' },
    { type: 'GENERIC', status: 'DONE', content: 'Command exited with code 0.\nCommand output:\ntool call denied by pre-tool hook: guard-secrets: echoed in stdout' },
    { type: 'GENERIC', status: 'ERROR', content: 'Encountered error in step execution: tool call denied by pre-tool hook: guard-secrets: looks like a private key' },
    { type: 'GENERIC', status: 'ERROR', content: 'Encountered error in step execution: tool call denied by pre-tool hook: guard-bash: pushing to main directly is not allowed' },
    { type: 'SYSTEM_MESSAGE', status: 'DONE', content: '<SYSTEM_MESSAGE>\nStop hook blocked termination: You edited /app/a.ts without running tests' },
  ];
  writeFileSync(join(logDir, 'transcript.jsonl'), lines.map(l => JSON.stringify(l)).join('\n'));

  const read = createCompanionActivityReader();
  const res = read({ conversationId: convId, appDataDir: dir });
  assert.equal(res.health.hookBlocks.total, 3);
  assert.equal(res.health.hookBlocks.bash, 1);
  assert.equal(res.health.hookBlocks.secrets, 1);
  assert.equal(res.health.hookBlocks.stop, 1);
  assert.deepEqual(
    res.health.hookBlocks.items.map(i => ({ kind: i.kind, reason: i.reason })),
    [
      { kind: 'stop', reason: 'You edited /app/a.ts without running tests' },
      { kind: 'bash', reason: 'pushing to main directly is not allowed' },
      { kind: 'secrets', reason: 'looks like a private key' },
    ]
  );
});

test('searchTranscripts matches cleaned user prompts and edited file paths', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gc-search-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const convA = join(dir, 'brain', 'chat-alpha', '.system_generated', 'logs');
  const convB = join(dir, 'brain', 'chat-beta', '.system_generated', 'logs');
  mkdirSync(convA, { recursive: true });
  mkdirSync(convB, { recursive: true });

  writeFileSync(join(convA, 'transcript.jsonl'), [
    JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\nFix printer latency bug in WillPOS\n</USER_REQUEST>\n<ADDITIONAL_METADATA>noise</ADDITIONAL_METADATA>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: '"/repo/scripts/print.ts"' } }] }),
  ].join('\n'));
  writeFileSync(join(convB, 'transcript.jsonl'), [
    JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\nStudy JWT replay defense\n</USER_REQUEST>' }),
  ].join('\n'));

  const byPrompt = searchTranscripts('printer', { appDataDirs: [dir] });
  assert.equal(byPrompt.length, 1);
  assert.equal(byPrompt[0].conversationId, 'chat-alpha');
  assert.equal(byPrompt[0].title, 'Fix printer latency bug in WillPOS');

  const byFile = searchTranscripts('print.ts', { appDataDirs: [dir] });
  assert.equal(byFile.length, 1);
  assert.equal(byFile[0].conversationId, 'chat-alpha');
  assert.match(byFile[0].snippet, /print\.ts/);

  assert.deepEqual(searchTranscripts('x', { appDataDirs: [dir] }), []);
});
