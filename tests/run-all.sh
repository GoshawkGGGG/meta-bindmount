#!/bin/sh
# 默认 sh 全量测试；设置 BUSYBOX 为可执行文件路径时追加 BusyBox 引擎轮次。
SCRIPT_DIR=$(CDPATH='' cd -P "$(dirname "$0")" && pwd) || exit 1
ROOT=$(CDPATH='' cd -P "$SCRIPT_DIR/.." && pwd) || exit 1
cd "$ROOT" || exit 1
fail=0

command -v python3 >/dev/null 2>&1 || { echo '缺少依赖: python3'; exit 1; }
command -v node >/dev/null 2>&1 || { echo '缺少依赖: node'; exit 1; }

run_engine_tests() {
    printf '\n== engine-suite.sh (%s) ==\n' "$1"
    if [ "$1" = busybox ]; then
        TEST_SHELL=$BUSYBOX TEST_SHELL_BUSYBOX=1 sh tests/engine-suite.sh || fail=1
    else
        TEST_SHELL=sh TEST_SHELL_BUSYBOX=0 sh tests/engine-suite.sh || fail=1
    fi
    printf '\n== engine-regress.sh (%s) ==\n' "$1"
    if [ "$1" = busybox ]; then
        TEST_SHELL="$BUSYBOX sh" sh tests/engine-regress.sh || fail=1
    else
        TEST_SHELL='sh' sh tests/engine-regress.sh || fail=1
    fi
    printf '\n== engine-matrix.sh (%s) ==\n' "$1"
    if [ "$1" = busybox ]; then
        TEST_SHELL="$BUSYBOX sh" sh tests/engine-matrix.sh || fail=1
    else
        TEST_SHELL='sh' sh tests/engine-matrix.sh || fail=1
    fi
}

run_webui_tests() {
    for test_file in webui-suite.js webui-state-suite.js engine-conf-crosscheck.js \
        webui-atomic-integration.js webui-module-switch-integration.js; do
        printf '\n== %s ==\n' "$test_file"
        node "tests/$test_file" || fail=1
    done
}

run_engine_tests sh
run_webui_tests

if [ -n "$BUSYBOX" ]; then
    if [ ! -x "$BUSYBOX" ]; then
        echo "BUSYBOX 不可执行: $BUSYBOX"
        exit 1
    fi
    run_engine_tests busybox
    printf '\n== engine-conf-crosscheck.js (busybox) ==\n'
    BUSYBOX=$BUSYBOX node tests/engine-conf-crosscheck.js || fail=1
else
    printf '\nSKIP: 未设置 BUSYBOX，跳过 BusyBox 轮次\n'
fi

printf '\nOVERALL: %s\n' "$([ "$fail" -eq 0 ] && echo PASS || echo FAIL)"
exit "$fail"
