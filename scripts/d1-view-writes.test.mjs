import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

// Replicated D1 sessions can reject writes to a view even with an
// INSTEAD OF trigger. Use the final schema so dropped views stay dropped.
test('Worker SQL writes only to tables, never to D1 views', () => {
  const db = new DatabaseSync(':memory:');
  const migrations = new URL('../migrations/', import.meta.url);
  const src = new URL('../src/', import.meta.url);
  try {
    for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
      db.exec(readFileSync(new URL(file, migrations), 'utf8'));
    }
    const views = new Set(db.prepare("SELECT lower(name) AS name FROM sqlite_schema WHERE type='view'").all().map(row => row.name));
    const writes = /\b(?:(?:insert(?:\s+or\s+\w+)?|replace)\s+into|update(?:\s+or\s+\w+)?|delete\s+from)\s+(?:(?:main|temp)\s*\.\s*)?(\w+)/gi;
    const violations = [];
    for (const file of readdirSync(src, { recursive: true })) {
      if (!/\.(?:[cm]?[jt]sx?|sql)$/.test(file)) continue;
      const text = readFileSync(new URL(file, src), 'utf8')
        .replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, ' ')
        .replace(/\\?["'`\[\]]/g, '');
      for (const match of text.matchAll(writes)) {
        if (views.has(match[1].toLowerCase())) violations.push(file + ': ' + match[0]);
      }
    }
    assert.deepEqual(violations, []);
  } finally {
    db.close();
  }
});
