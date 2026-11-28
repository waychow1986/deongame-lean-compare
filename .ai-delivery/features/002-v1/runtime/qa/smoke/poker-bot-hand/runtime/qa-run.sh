#!/usr/bin/env bash
# 冒烟用例入口：只依赖 pg（清理测试用户），在工作目录安装
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(pwd)"
export QA_EVIDENCE_DIR="${QA_EVIDENCE_DIR:-$WORK/evidence}"
mkdir -p "$QA_EVIDENCE_DIR"
if [ ! -d "$WORK/node_modules/pg" ]; then
  [ -f "$WORK/package.json" ] || echo '{"name":"qa-smoke","version":"1.0.0","private":true}' > "$WORK/package.json"
  npm i --no-audit --no-fund pg@8 > "$QA_EVIDENCE_DIR/npm-install.log" 2>&1 || true
fi
node "$HERE/qa/main.js"
[ -s "${QA_RESULT_PATH:-$WORK/result.json}" ] || exit 1
exit 0
