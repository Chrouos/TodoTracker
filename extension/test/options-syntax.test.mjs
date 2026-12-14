import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 管理頁的每個模組（options.js 和拆出去的分頁）都要能當 ES module 解析
const dir = fileURLToPath(new URL('../src/options/', import.meta.url));
for (const name of readdirSync(dir).filter((file) => file.endsWith('.js'))) {
  assert.doesNotThrow(
    () => execFileSync(process.execPath, [
      '--experimental-vm-modules',
      '-e',
      "const fs = require('node:fs'); const vm = require('node:vm'); new vm.SourceTextModule(fs.readFileSync(process.argv[1], 'utf8'));",
      dir + name,
    ], { stdio: 'pipe' }),
    `${name} should parse as an ES module`,
  );
}
