import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { unstable_readConfig } from 'wrangler';
import {
  providerValueCounts, providerValueFields, providerValuePlan, providerValueProjectionQuery,
} from './provider-value-cutover.mjs';

const cutoverMigration = '0186_provider_columns.sql';
const hostedDatabaseId = 'd75ecd5d-335a-42b9-8fee-db391a1cdf19';

function pendingValues(rows) {
  const byField = new Map(rows.map(row => [row.field, row.expected]));
  if (rows.length !== providerValueFields.length || providerValueFields.some(field => {
    const count = byField.get(field);
    return !Number.isSafeInteger(count) || count < 0;
  })) throw new Error('Incomplete provider value counts');
  return rows.some(({ expected }) => expected > 0);
}

export function runSelfHostUpgrade({ apply, counts, cutover }) {
  apply('through-0186');
  const pending = counts();
  if (pendingValues(pending)) {
    cutover(pending);
    if (pendingValues(counts())) throw new Error('Provider values remain after the cutover');
  }
  apply('after-0186');
}

function upgrade() {
  const { values } = parseArgs({ options: {
    config: { type: 'string', default: 'wrangler.toml' },
    remote: { type: 'boolean' },
    'persist-to': { type: 'string' },
  } });
  const configPath = resolve(values.config);
  const config = unstable_readConfig({ config: configPath });
  const database = config.d1_databases.find(({ binding }) => binding === 'DB');
  if (!database) throw new Error('The self-host Wrangler configuration must define the DB binding');
  if (values.remote && (database.database_id?.toLowerCase() === hostedDatabaseId || !database.database_id)) {
    throw new Error('Remote self-host upgrades require a database ID belonging to your own site');
  }
  if (values.remote && values['persist-to']) throw new Error('--persist-to is for local D1 only');

  const source = resolve(dirname(configPath), database.migrations_dir ?? 'migrations');
  const ledger = (database.migrations_table ?? 'd1_migrations').replaceAll('"', '""');
  const migrations = readdirSync(source).filter(name => name.endsWith('.sql')).sort();
  const cutoverIndex = migrations.indexOf(cutoverMigration);
  if (cutoverIndex < 0) throw new Error(`Missing ${cutoverMigration} in ${source}`);
  const temporary = mkdtempSync(join(tmpdir(), 'hearthroom-self-host-'));
  const require = createRequire(import.meta.url);
  const cli = join(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js');
  const localState = resolve(values['persist-to'] ?? join(dirname(configPath), '.wrangler/state'));
  const target = values.remote ? ['--remote'] : ['--local', '--persist-to', localState];

  try {
    const { migrations_pattern: _originalPattern, ...stagedDatabase } = database;
    const phaseConfig = join(temporary, 'wrangler.json');
    const phaseDir = join(temporary, 'migrations');
    mkdirSync(phaseDir);
    writeFileSync(phaseConfig, JSON.stringify({
      name: config.name,
      compatibility_date: config.compatibility_date,
      account_id: config.account_id,
      d1_databases: [{ ...stagedDatabase, migrations_dir: 'migrations' }],
    }));
    const invoke = (args, capture = false) => {
      const result = spawnSync(process.execPath, [
        cli, 'd1', ...args, '--config', phaseConfig, ...target,
      ], { encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(`Wrangler ${args[0]} ${args[1]} failed`);
      return result.stdout;
    };
    const query = sql => JSON.parse(invoke(['execute', 'DB', '--json', '--command', sql], true))
      .flatMap(({ results }) => results);
    runSelfHostUpgrade({
      apply(stage) {
        const files = stage === 'through-0186'
          ? migrations.slice(0, cutoverIndex + 1) : migrations.slice(cutoverIndex + 1);
        if (!files.length) return;
        for (const name of files) copyFileSync(join(source, name), join(phaseDir, name));
        invoke(['migrations', 'apply', 'DB']);
        const applied = new Set(query(`SELECT name FROM "${ledger}";`).map(row => row.name));
        const pending = files.filter(name => !applied.has(name));
        if (pending.length) throw new Error(`D1 migrations still pending: ${pending.join(', ')}`);
      },
      counts: () => query(providerValueCounts()),
      cutover(counts) {
        const plan = join(temporary, 'provider-values.sql');
        const triggers = query(providerValueProjectionQuery());
        writeFileSync(plan, providerValuePlan('self-host-provider-values', counts, 'forward', triggers));
        invoke(['execute', 'DB', '--file', plan]);
      },
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    upgrade();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
