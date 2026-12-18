import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const destDir = path.join(root, 'public', 'mediapipe', 'wasm');

async function main() {
  try {
    await fs.access(srcDir);
  } catch {
    return;
  }
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir);
  await Promise.all(
    entries.map((file) => fs.copyFile(path.join(srcDir, file), path.join(destDir, file)))
  );
}

main().catch((err) => {
  console.error('[sync-mediapipe] failed:', err);
  process.exit(1);
});
