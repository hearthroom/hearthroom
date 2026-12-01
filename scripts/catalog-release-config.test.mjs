import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bindCatalogReleaseDatabase } from './catalog-release-config.mjs';

const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
const fixtureId = '96407b36-2843-4bb6-9ae2-61119327ae69';

test('only binds the existing catalog database, preserving the primary database and both read flags', () => {
  const result = bindCatalogReleaseDatabase(config, fixtureId);
  assert.equal(result.replace(`database_id = "${fixtureId}"\n`, ''), config);
  assert.match(result, new RegExp(`binding = "PUBLIC_CATALOG"\\ndatabase_name = "Hearthroom-Public-Catalog"\\ndatabase_id = "${fixtureId}"\\n`));
  assert.match(result, /^PUBLIC_CATALOG_COUNTS_ENABLED = "(true|false)"$/m);
  assert.match(result, /^PUBLIC_CATALOG_TAGS_ENABLED = "(true|false)"$/m);
});

test('rejects missing, malformed, already resolved or ambiguous catalog bindings', () => {
  assert.throws(() => bindCatalogReleaseDatabase(config, undefined), /valid catalog database ID/);
  const primary = config.match(/database_id = "([0-9a-f-]+)"/i)[1];
  assert.throws(() => bindCatalogReleaseDatabase(config, primary), /separate from the primary/);
  assert.throws(() => bindCatalogReleaseDatabase(config, 'bad"\n#invalid'), /valid catalog database ID/);
  assert.throws(() => bindCatalogReleaseDatabase(bindCatalogReleaseDatabase(config, fixtureId), fixtureId), /one unresolved/);
  assert.throws(() => bindCatalogReleaseDatabase(config + '\n' + config, fixtureId), /one unresolved/);
  assert.throws(() => bindCatalogReleaseDatabase(config.replace('binding = "PUBLIC_CATALOG"', 'binding = "OTHER"'), fixtureId), /one unresolved/);
});
