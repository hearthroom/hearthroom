import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const catalogBinding = '[[d1_databases]]\nbinding = "PUBLIC_CATALOG"\ndatabase_name = "Hearthroom-Public-Catalog"\nmigrations_dir = "catalog-migrations"\n';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function bindCatalogReleaseDatabase(config, databaseId) {
  if (!uuid.test(databaseId ?? '')) throw new Error('A valid catalog database ID is required');
  if (config.split(catalogBinding).length !== 2) throw new Error('Expected one unresolved PUBLIC_CATALOG binding');
  if (config.toLowerCase().includes(`database_id = "${databaseId.toLowerCase()}"`)) {
    throw new Error('The catalog database must be separate from the primary');
  }

  const resolved = catalogBinding.replace('migrations_dir', `database_id = "${databaseId}"\nmigrations_dir`);
  return config.replace(catalogBinding, resolved);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const source = new URL('../wrangler.toml', import.meta.url);
    const config = bindCatalogReleaseDatabase(readFileSync(source, 'utf8'), process.env.HEARTHROOM_PUBLIC_CATALOG_D1_ID);
    const output = new URL(`../.wrangler-catalog-${randomUUID()}.toml`, import.meta.url);
    writeFileSync(output, config, { mode: 0o600, flag: 'wx' });
    process.stdout.write(fileURLToPath(output) + '\n');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
