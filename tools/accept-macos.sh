#!/bin/bash
set -eu
mkdir -p artifacts
npm run build
cargo build --locked --manifest-path src-tauri/Cargo.toml --example desktop --features tauri/custom-protocol
swiftc tools/fixture.swift -o artifacts/fixture
artifacts/fixture &
fixture=$!
trap 'kill "$fixture" 2>/dev/null || true' EXIT
sleep 1
export CARDLENS_ACCEPT_ROOT="$(mktemp -d "$PWD/artifacts/accept.XXXXXX")"
# 只限制验收子进程的 IP 外联，不修改系统网络设置。
run_offline() {
  /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))' src-tauri/target/debug/examples/desktop
}
CARDLENS_FIXTURE_PID=$fixture run_offline
CARDLENS_REOPEN=1 run_offline
