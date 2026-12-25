#!/bin/bash
set -eu
mkdir -p artifacts
npm run build
cargo build --locked --manifest-path src-tauri/Cargo.toml --example desktop --features tauri/custom-protocol
export CARDLENS_ACCEPT_ROOT="$(mktemp -d "$PWD/artifacts/accept.XXXXXX")"
# 只限制验收子进程的 IP 外联，不修改系统网络设置。
run_offline() {
  /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))' src-tauri/target/debug/examples/desktop
}
if [ "${1:-}" = "--classic" ]; then
  CARDLENS_CLASSIC=1 run_offline
  exit
fi
swiftc tools/fixture.swift -o artifacts/fixture
artifacts/fixture &
fixture=$!
trap 'kill "$fixture" 2>/dev/null || true' EXIT
sleep 1
if [ "${1:-}" = "--snip" ]; then
  CARDLENS_FIXTURE_PID=$fixture CARDLENS_SNIP_TEST=1 run_offline
  exit
fi
CARDLENS_FIXTURE_PID=$fixture run_offline
CARDLENS_FIXTURE_PID=$fixture CARDLENS_REOPEN=1 run_offline
# 在本次临时库中模拟进程写到一半退出，验证下次启动只清理登记过的文件。
mkdir "$CARDLENS_ACCEPT_ROOT/templates/900"
printf partial > "$CARDLENS_ACCEPT_ROOT/templates/900/0.png"
printf keep > "$CARDLENS_ACCEPT_ROOT/templates/900/notes"
sqlite3 "$CARDLENS_ACCEPT_ROOT/cardlens.db" 'INSERT INTO file_jobs(id,n) VALUES(900,2);'
CARDLENS_STORAGE_TEST=1 run_offline
test ! -e "$CARDLENS_ACCEPT_ROOT/templates/900/0.png"
test -f "$CARDLENS_ACCEPT_ROOT/templates/900/notes"
