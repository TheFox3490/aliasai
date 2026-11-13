import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export function migrateStore(db: DatabaseSync, file: string, version: number, hasData: boolean, migrate: (current: number) => void) {
  const current = Number(db.prepare('PRAGMA user_version').get()?.user_version);
  if (current > version) throw new Error('База данных создана более новой версией AliasAI.');
  if (current === version) return;
  if (hasData) db.prepare('VACUUM INTO ?').run(`${file}.before-v${version}-${randomUUID()}.bak`);
  db.exec('BEGIN IMMEDIATE');
  try {
    migrate(current);
    db.exec(`PRAGMA user_version=${version}; COMMIT;`);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
