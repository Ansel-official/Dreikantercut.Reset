import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const sourceDirs = ['src', 'electron', 'scripts', 'plugins'];
const extensions = new Set(['.js', '.mjs', '.cjs']);

async function collectFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collectFiles(fullPath));
    else if (extensions.has(fullPath.slice(fullPath.lastIndexOf('.')))) files.push(fullPath);
  }
  return files;
}

let failed = 0;
for (const dir of sourceDirs) {
  let files;
  try {
    files = await collectFiles(join(root, dir));
  } catch (error) {
    if (error.code === 'ENOENT') continue;
    throw error;
  }
  for (const file of files.sort()) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    const name = relative(root, file).replaceAll('\\', '/');
    if (result.status === 0) {
      console.log(`ok  ${name}`);
    } else {
      failed += 1;
      console.error(`FAIL ${name}\n${result.stderr || result.error?.message || ''}`);
    }
  }
}

if (failed) {
  console.error(`\n${failed} 个文件未通过语法检查`);
  process.exit(1);
}
console.log('\n所有 JavaScript 文件均通过 node --check');
