# Developer Guide

## Pre-publishing checklist
* Run unit + integration tests: `node ./test/runTest.js` (or `npm test`)
* Run linter (if devDependencies are installed): `npx eslint extension.js rainbow_utils.js json_parse.js autodetect_json_dataset.js rbql_client.js`
* Check what files will be packaged in the VSIX: `npx @vscode/vsce ls`
* Verify `version` in `package.json` and the latest entry in `CHANGELOG.md` are up to date.

## Debugging the extension
1. Open the `vscode_rainbow_json` directory in VS Code.
2. Select **Run Extension** in the Run and Debug pane and press `F5`.
3. Optional: enable `rainbow-json.enable_debug_logging` in settings to view detailed logs in the `rainbow_json_debug_channel` Output channel.

## Running unit tests (without VS Code)
```bash
node ./unit_tests.js
```
(Or `npm run unit-test`. Pass `--list` to list tests or `-f` for fail-fast mode.)

## Running integration tests

### From the command line (recommended)
```bash
node ./test/runTest.js
```
(Or `npm test`. Runs `unit_tests.js` first and aborts before launching VS Code if any unit test fails.)

* Requires no extra npm dependencies — launches your locally installed VS Code binary in an isolated temporary `--user-data-dir` and `--extensions-dir`.
* Adjust the visual pause between steps (default `1500`ms) with `--delay-ms`: `node ./test/runTest.js --delay-ms=100` (or set `RAINBOW_JSON_TEST_DELAY_MS`).
* Override the VS Code executable path if needed: `VSCODE_BIN=/path/to/code node ./test/runTest.js`

### From inside VS Code
1. Open the `vscode_rainbow_json` directory in VS Code.
2. Select **Extension Tests** in the Run and Debug pane and press `F5`.

## Publishing

### VS Code Marketplace

#### GitHub Actions Trusted Publishing (recommended)
1. Bump `version` in `package.json` and update `CHANGELOG.md`.
2. Commit and push to `main`.
3. In GitHub, open **Actions → Publish Extension → Run workflow** (`.github/workflows/release.yml`). It runs `unit_tests.js`, packages the VSIX, and publishes via Marketplace Trusted Publishing (OIDC) without needing a PAT.

#### Legacy PAT method (outdated — will stop working in Jan 2027)
```bash
vsce publish minor -p <key>
```
(Or `npx @vscode/vsce publish -p <key>` to publish the exact version currently in `package.json`.)

Note: if `node_modules/` or `package-lock.json` exist locally, they are excluded from the package via `.vscodeignore`.

### Open VSX
```bash
npx ovsx publish -p <openvsx_token>
```
Unlike `vsce publish <major|minor|patch>`, `ovsx` publishes the version directly from `package.json` without modifying it. See https://github.com/eclipse/openvsx/wiki/Publishing-Extensions.
