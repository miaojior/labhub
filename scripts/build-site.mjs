import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wikiBuild = path.join(projectRoot, 'wiki', '.vitepress', 'dist');
const bundledWikiRoot = path.join(projectRoot, 'web', 'public', 'wiki');
const bundledWiki = path.join(bundledWikiRoot, 'docs');

function runNpm(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', args, { cwd, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`npm ${args.join(' ')} exited with code ${code}`));
    });
  });
}

await runNpm(['run', 'build'], path.join(projectRoot, 'wiki'));
await rm(bundledWikiRoot, { recursive: true, force: true });
await mkdir(bundledWikiRoot, { recursive: true });
await cp(wikiBuild, bundledWiki, { recursive: true });
await runNpm(['run', 'build'], path.join(projectRoot, 'web'));
