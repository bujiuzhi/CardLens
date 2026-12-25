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
CARDLENS_FIXTURE_PID=$fixture src-tauri/target/debug/examples/desktop
