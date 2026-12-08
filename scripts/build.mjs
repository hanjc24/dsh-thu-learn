// 构建：TS 源码（含 vendor 里的 thu-learn-lib）打成自包含 ESM；客户端模块按官方模板原样拷贝。
import { copyFile, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';

/** 把 `@robertying/thu-learn-lib` 指到 vendor 里的源码（已含 SSO 回跳修复）。 */
export const vendorAlias = {
  '@robertying/thu-learn-lib': './vendor/thu-learn-lib/src/index.ts',
  '@robertying/thu-learn-lib/cookies': './vendor/thu-learn-lib/src/cookies.ts',
};

const shared = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: true,
  logLevel: 'warning',
  alias: vendorAlias,
  // 第三方代码（MIT/BSD/ISC/Unlicense）随包分发，许可证原文见 THIRD_PARTY_NOTICES.md；
  // 'eof' 会把源文件里自带的 /*! ... */ 声明保留到产物末尾。
  legalComments: 'eof',
  banner: {
    js: '/*! dsh-thu-learn | MIT License | bundles third-party code under its own licenses; see THIRD_PARTY_NOTICES.md */',
  },
  // DSH 的服务由宿主提供，不进包
  external: ['@deepseek-ai/*'],
};

await mkdir('lib', { recursive: true });
await Promise.all([
  build({ ...shared, entryPoints: ['src/index.ts'], outfile: 'lib/index.js' }),
  build({ ...shared, entryPoints: ['src/link/trust.ts'], outfile: 'lib/trust.js' }),
  build({ ...shared, entryPoints: ['src/link/service.ts'], outfile: 'lib/service.js' }),
  build({ ...shared, entryPoints: ['src/link/store.ts'], outfile: 'lib/store.js' }),
  build({ ...shared, entryPoints: ['src/link/save.ts'], outfile: 'lib/save.js' }),
  build({ ...shared, entryPoints: ['src/tools/filters.ts'], outfile: 'lib/filters.js' }),
]);
// 客户端模块：保持 window.__ModuleLoader__.load 原样，不做打包转换。
await copyFile('src/client/index.js', 'lib/client.js');
console.log('built lib/index.js, lib/trust.js, lib/service.js, lib/store.js, lib/client.js');
