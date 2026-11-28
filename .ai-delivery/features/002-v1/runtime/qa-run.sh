#!/usr/bin/env bash
# 独立测试入口：在工作目录安装依赖后执行驱动层
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(pwd)"
export QA_EVIDENCE_DIR="${QA_EVIDENCE_DIR:-$WORK/evidence}"
mkdir -p "$QA_EVIDENCE_DIR"
if [ ! -d "$WORK/node_modules/pg" ] || [ ! -d "$WORK/node_modules/playwright" ]; then
  [ -f "$WORK/package.json" ] || echo '{"name":"qa-work","version":"1.0.0","private":true}' > "$WORK/package.json"
  npm i --no-audit --no-fund pg@8 playwright@1 > "$QA_EVIDENCE_DIR/npm-install.log" 2>&1 || true
fi
# 界面场景（TS-01、05、06、07、15、27、31、38、55、58、64）需要浏览器
(cd "$WORK" && npx playwright install chromium > "$QA_EVIDENCE_DIR/playwright-install.log" 2>&1) || true
cd "$WORK"
NODE_PATH="$WORK/node_modules" node "$HERE/qa/main.js"
rc=$?
if [ ! -s "${QA_RESULT_PATH:-$WORK/result.json}" ]; then echo "result not written (rc=$rc)" >&2; exit 1; fi
exit 0
