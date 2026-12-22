LOCAL_TAURI_SIGNING_KEY := .tauri/cursor-byok.local.key
# Escape Make's prerequisite syntax before quoting the path in the recipes.
_key_empty :=
_key_space := $(_key_empty) $(_key_empty)
_key_path := $(subst $(_key_space),\$(_key_space),$(LOCAL_TAURI_SIGNING_KEY))
_local_key_target := $(subst :,\:,$(_key_path))
.SECONDEXPANSION:

.PHONY: check dev-web dev-server dev-desktop build-web build-server build-desktop build-docker

check:
	cargo fmt --all -- --check
	cargo clippy --workspace --all-targets -- -D warnings
	cargo test --workspace --all-targets
	npm --prefix apps/desktop run check

dev-web:
	npm --prefix apps/desktop run dev:web

dev-server:
	CURSOR_CONSOLE_DIR=apps/desktop/dist cargo run --package cursor-server --bin cursor-server

dev-desktop:
	npm --prefix apps/desktop run tauri:dev

build-web:
	npm --prefix apps/desktop run build

build-server:
	cargo build --release --package cursor-server --bin cursor-server

ifeq ($(OS),Windows_NT)
$(_local_key_target):
	@powershell -NoProfile -Command "New-Item -ItemType Directory -Force -Path ([System.IO.Path]::GetDirectoryName([System.IO.Path]::GetFullPath('$@'))) | Out-Null; & './apps/desktop/node_modules/.bin/tauri.cmd' signer generate --ci --write-keys '$@'"

build-desktop: $$(_key_path)
	@node -e "const { spawnSync } = require('node:child_process'); const result = spawnSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', '--bundles', 'nsis'], { cwd: 'apps/desktop', stdio: 'inherit', env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: require('node:path').resolve(process.argv[1]), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' } }); process.exit(result.status ?? 1)" "$(LOCAL_TAURI_SIGNING_KEY)"
else
$(_local_key_target):
	@install -d -m 700 "$$(dirname -- "$@")"
	@apps/desktop/node_modules/.bin/tauri signer generate --ci --write-keys "$@" >/dev/null
	@chmod 600 "$@" "$@.pub"

build-desktop: $$(_key_path)
	TAURI_SIGNING_PRIVATE_KEY="$$(node -p 'require("node:path").resolve(process.argv[1])' -- "$(LOCAL_TAURI_SIGNING_KEY)")" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" npm --prefix apps/desktop run tauri:build
endif

build-docker:
	docker build --tag cursor-byok:local .
