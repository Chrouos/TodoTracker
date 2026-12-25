// 產生上架用的 zip：dist/TodoTracker-<版本>.zip。用法：node scripts/pack.mjs
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { root } from './demo/chrome.mjs';

const dist = join(root, 'dist'), build = join(dist, 'TodoTracker');
rmSync(build, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
const skip = /^(\..*|test|store-assets|.*\.md|.*\.test\.m?js)$/;
cpSync(join(root, 'extension'), build, { recursive: true, filter: (from) => from === join(root, 'extension') || !skip.test(basename(from)) });

const file = join(build, 'manifest.json'), manifest = JSON.parse(readFileSync(file, 'utf8'));
delete manifest.key;                    // 商店自己配發 ID，上傳帶 key 會被拒絕
delete manifest.externally_connectable; // 只給本機開發的 web/ 用，商店版不對任何網頁開放
writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);

const zip = join(dist, `TodoTracker-${manifest.version}.zip`);
rmSync(zip, { force: true });
const packed = spawnSync('zip', ['-q', '-r', '-X', zip, '.'], { cwd: build, encoding: 'utf8' });
if (packed.status !== 0) { console.error(packed.stderr || '找不到 zip 指令'); process.exit(1); }
console.log(zip);
