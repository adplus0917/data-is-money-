// The platform is BuildToKey. Older deploys kept the database at …/cph.db; on first boot after the
// rename, if the new file is missing and the old one exists in the same folder, it is MOVED (with its
// -wal and -shm companions) — the data is kept, only the name changes. Never overwrites anything.
import { existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function resolveDbPath(path: string): string {
  if (!path.endsWith('buildtokey.db') || existsSync(path)) return path;
  const legacy = join(dirname(path), 'cph.db');
  if (!existsSync(legacy)) return path;
  renameSync(legacy, path);
  for (const ext of ['-wal', '-shm']) if (existsSync(legacy + ext)) renameSync(legacy + ext, path + ext);
  console.log(`BuildToKey: database renamed ${legacy} -> ${path} (data kept)`);
  return path;
}
