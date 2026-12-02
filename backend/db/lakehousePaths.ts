import fs from 'fs';
import path from 'path';

const ROOT_DIR = process.cwd();
const LAKEHOUSE_ROOT = path.resolve(ROOT_DIR, process.env.LAKEHOUSE_DIR || './lakehouse');
const EXPORTS_ROOT = path.resolve(ROOT_DIR, process.env.EXPORTS_DIR || './exports');

export const PATHS = {
  lakehouseRoot: LAKEHOUSE_ROOT,
  bronzeRaw: path.join(LAKEHOUSE_ROOT, 'bronze', 'raw'),
  bronzeParquet: path.join(LAKEHOUSE_ROOT, 'bronze', 'parquet'),
  silverParquet: path.join(LAKEHOUSE_ROOT, 'silver'),
  goldParquet: path.join(LAKEHOUSE_ROOT, 'gold'),
  warehouseDir: path.join(LAKEHOUSE_ROOT, 'warehouse'),
  warehouseDb: path.join(LAKEHOUSE_ROOT, 'warehouse', 'indiafloodlake.duckdb'),
  exportsDir: EXPORTS_ROOT,
};

export function ensureLakehouseDirectories(): void {
  const dirs = [
    PATHS.bronzeRaw,
    PATHS.bronzeParquet,
    PATHS.silverParquet,
    PATHS.goldParquet,
    PATHS.warehouseDir,
    PATHS.exportsDir,
  ];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export function sanitizeFilename(filename: string): string {
  const base = path.basename(filename);
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `upload_${Date.now()}.dat`;
  }
  return cleaned;
}

export function resolveConfinedPath(baseDir: string, relativeOrFile: string): string {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, relativeOrFile);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Path traversal attempt rejected');
  }
  return resolved;
}

export function sqlEscapePath(filePath: string): string {
  return filePath.replace(/'/g, "''");
}
