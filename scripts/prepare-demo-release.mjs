import path from 'node:path';
import {repo,archive} from './shared.mjs';
const src = process.argv[2] || process.env.DEMO_SOURCE_DIR;
if(process.argv.includes('--help') || !src) {
  console.log('用法: node scripts/prepare-demo-release.mjs <只读源项目目录>  (或设置 DEMO_SOURCE_DIR)');
  process.exitCode = process.argv.includes('--help') ? 0 : 1;
} else {
  archive('build',path.resolve(src),path.join(repo,'release-artifacts'));
}

