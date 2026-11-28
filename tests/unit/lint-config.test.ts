import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';

// 复现 S12 构建失败：`npm run lint`（eslint .）把交付目录下的独立测试脚本（CommonJS）也纳入检查而报错。
describe('eslint 配置', () => {
  it('不检查交付目录 .ai-delivery 下的独立测试脚本', async () => {
    const eslint = new ESLint({ cwd: process.cwd() });
    expect(await eslint.isPathIgnored('.ai-delivery/features/002-v1/runtime/qa/lib.js')).toBe(true);
  });

  it('对整个仓库运行 lint 没有错误', async () => {
    const eslint = new ESLint({ cwd: process.cwd() });
    const results = await eslint.lintFiles(['.']);
    const errors = results.filter((r) => r.errorCount > 0).map((r) => r.filePath);
    expect(errors).toEqual([]);
  }, 120_000);
});
