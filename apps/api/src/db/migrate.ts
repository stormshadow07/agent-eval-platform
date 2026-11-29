import { DataSource } from 'typeorm';
import { loadConfig } from '../config';
import { dataSourceOptions } from './data-source';

/** `npm run migration:run -w @evals/api`: applies pending migrations and exits. */
async function main(): Promise<void> {
  const ds = new DataSource(dataSourceOptions(loadConfig().dbPath));
  await ds.initialize();
  const applied = await ds.runMigrations();
  console.log(`applied ${applied.length} migration(s)`);
  await ds.destroy();
}
void main();
