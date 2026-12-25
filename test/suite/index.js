'use strict';

const assert = require('assert');
const vscode = require('vscode');

const EXTENSION_ID = 'mechatroner.rainbow-json';
const AMBIENT_TOKEN_TYPE = 'rainbow4';
const DEFAULT_VISUAL_DELAY_MS = 1500;


function get_visual_delay_ms() {
    let env_val = process.env.RAINBOW_JSON_TEST_DELAY_MS;
    if (env_val === undefined || env_val === '') {
        return DEFAULT_VISUAL_DELAY_MS;
    }
    let parsed = Number(env_val);
    if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`Invalid RAINBOW_JSON_TEST_DELAY_MS value: ${env_val}`);
    }
    return parsed;
}


const VISUAL_DELAY_MS = get_visual_delay_ms();


function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}


function log_message(msg) {
    console.log('###RAINBOW_JSON_INTEGRATION_TEST### ' + msg);
}


function decode_semantic_tokens(data, token_types) {
    let result = [];
    let line = 0;
    let start = 0;
    for (let i = 0; i + 4 < data.length; i += 5) {
        let delta_line = data[i];
        let delta_start = data[i + 1];
        let length = data[i + 2];
        let token_type_idx = data[i + 3];
        if (delta_line > 0) {
            line += delta_line;
            start = delta_start;
        } else {
            start += delta_start;
        }
        result.push({
            line: line,
            start: start,
            length: length,
            type: token_types[token_type_idx]
        });
    }
    return result;
}


async function wait_for_extension_active(timeout_ms=5000) {
    let ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert(ext, `Extension ${EXTENSION_ID} not found`);
    let deadline = Date.now() + timeout_ms;
    while (!ext.isActive && Date.now() < deadline) {
        await sleep(50);
    }
    assert(ext.isActive, `Extension ${EXTENSION_ID} did not activate within ${timeout_ms}ms`);
}


async function get_semantic_tokens_for_doc(doc, timeout_ms=5000) {
    let full_range = new vscode.Range(0, 0, doc.lineCount - 1, doc.lineAt(doc.lineCount - 1).text.length);
    let deadline = Date.now() + timeout_ms;
    let legend = null;
    while (Date.now() < deadline) {
        legend = await vscode.commands.executeCommand('vscode.provideDocumentRangeSemanticTokensLegend', doc.uri);
        if (legend && legend.tokenTypes && legend.tokenTypes.indexOf('rainbow2') !== -1) {
            break;
        }
        await sleep(50);
    }
    assert(legend && legend.tokenTypes && legend.tokenTypes.indexOf('rainbow2') !== -1, 'Rainbow JSON semantic tokens legend was not registered');

    let semantic_tokens = await vscode.commands.executeCommand('vscode.provideDocumentRangeSemanticTokens', doc.uri, full_range);
    if (!semantic_tokens || !semantic_tokens.data) {
        return [];
    }
    return decode_semantic_tokens(semantic_tokens.data, legend.tokenTypes);
}


async function test_autodetect_single_object_json(test_folder_uri) {
    log_message('Testing autodetection on orders_dataset.json');
    let uri = vscode.Uri.joinPath(test_folder_uri, 'json_files', 'orders_dataset.json');
    let doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await wait_for_extension_active();

    let tokens = await get_semantic_tokens_for_doc(doc);
    let rainbow_tokens = tokens.filter(t => t.type !== AMBIENT_TOKEN_TYPE);
    assert.strictEqual(rainbow_tokens.length, 16, `Expected 16 highlighted tokens (4 orders x 4 keys), got ${rainbow_tokens.length}`);

    // All highlighted keys must be inside the "orders" array (lines 4..7), never on top-level metadata (lines 1..2).
    for (let tok of rainbow_tokens) {
        assert(tok.line >= 4 && tok.line <= 7, `Unexpected highlight outside dataset on line ${tok.line}`);
    }
    let distinct_types = new Set(rainbow_tokens.map(t => t.type));
    assert.strictEqual(distinct_types.size, 4, `Expected 4 distinct rainbow token types, got ${distinct_types.size}`);

    // Default default_json_syntax is "external": no ambient wipeout on metadata (lines 0..2), ambient wipeout inside dataset (lines 3..8).
    let ambient_outside = tokens.filter(t => t.type === AMBIENT_TOKEN_TYPE && (t.line <= 2 || t.line >= 9));
    let ambient_inside = tokens.filter(t => t.type === AMBIENT_TOKEN_TYPE && t.line >= 3 && t.line <= 8);
    assert.strictEqual(ambient_outside.length, 0, `Expected 0 ambient tokens outside dataset, got ${ambient_outside.length}`);
    assert(ambient_inside.length > 0, 'Expected ambient tokens inside dataset');
    log_message('PASS: orders_dataset.json autodetected and highlighted');
    await sleep(VISUAL_DELAY_MS);
}


async function test_autodetect_plaintext_jsonl(test_folder_uri) {
    log_message('Testing autodetection on plaintext events_stream.txt');
    let uri = vscode.Uri.joinPath(test_folder_uri, 'json_files', 'events_stream.txt');
    let doc = await vscode.workspace.openTextDocument(uri);
    assert.strictEqual(doc.languageId, 'plaintext');
    await vscode.window.showTextDocument(doc);
    await wait_for_extension_active();

    let tokens = await get_semantic_tokens_for_doc(doc);
    let rainbow_tokens = tokens.filter(t => t.type !== AMBIENT_TOKEN_TYPE);
    assert.strictEqual(rainbow_tokens.length, 16, `Expected 16 highlighted tokens (4 JSONL records x 4 keys), got ${rainbow_tokens.length}`);
    let distinct_types = new Set(rainbow_tokens.map(t => t.type));
    assert.strictEqual(distinct_types.size, 4, `Expected 4 distinct rainbow token types, got ${distinct_types.size}`);
    log_message('PASS: events_stream.txt plaintext JSONL autodetected and highlighted');
    await sleep(VISUAL_DELAY_MS);
}


async function test_no_autodetect_for_config_json(test_folder_uri) {
    log_message('Testing non-dataset config_no_dataset.json');
    let uri = vscode.Uri.joinPath(test_folder_uri, 'json_files', 'config_no_dataset.json');
    let doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await wait_for_extension_active();

    let tokens = await get_semantic_tokens_for_doc(doc);
    let rainbow_tokens = tokens.filter(t => t.type !== AMBIENT_TOKEN_TYPE);
    assert.strictEqual(rainbow_tokens.length, 0, `Expected 0 highlighted tokens for non-dataset JSON, got ${rainbow_tokens.length}`);
    log_message('PASS: config_no_dataset.json produced no autodetected highlights');
    await sleep(VISUAL_DELAY_MS);
}


async function wait_for_new_result_editor(original_uri, timeout_ms=10000) {
    let deadline = Date.now() + timeout_ms;
    while (Date.now() < deadline) {
        let editor = vscode.window.activeTextEditor;
        if (editor && editor.document && editor.document.uri.toString() !== original_uri.toString() && editor.document.getText().trim().length > 0) {
            return editor.document;
        }
        await sleep(100);
    }
    assert.fail(`Timed out waiting for RBQL result document after ${timeout_ms}ms`);
}


async function test_rbql_js(test_folder_uri) {
    log_message('Testing RBQL with JS backend on orders_dataset.json');
    let uri = vscode.Uri.joinPath(test_folder_uri, 'json_files', 'orders_dataset.json');
    let doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await wait_for_extension_active();

    let test_task = {
        rbql_backend: 'js',
        rbql_query: "SELECT a.customer.toUpperCase() AS name, Math.round(a.total) AS rounded WHERE a.status == 'shipped' ORDER BY a.total DESC",
        integration_test_delay: VISUAL_DELAY_MS
    };
    await vscode.commands.executeCommand('rainbow-json.RBQL', test_task);

    let result_doc = await wait_for_new_result_editor(uri);
    assert.strictEqual(result_doc.languageId, 'json');
    let parsed_rows = JSON.parse(result_doc.getText());
    assert.deepStrictEqual(parsed_rows, [
        { name: 'CAROL', rounded: 125 },
        { name: 'ALICE', rounded: 43 }
    ]);
    log_message('PASS: RBQL JS backend query returned expected JSON array');
    await sleep(VISUAL_DELAY_MS);
}


async function test_rbql_python(test_folder_uri) {
    log_message('Testing RBQL with Python backend on events_stream.txt');
    let uri = vscode.Uri.joinPath(test_folder_uri, 'json_files', 'events_stream.txt');
    let doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await wait_for_extension_active();

    let test_task = {
        rbql_backend: 'python',
        rbql_query: "SELECT '[{}]'.format(a.service.upper()) AS svc, a.msg WHERE a.level != 'INFO' ORDER BY a.service",
        integration_test_delay: VISUAL_DELAY_MS
    };
    await vscode.commands.executeCommand('rainbow-json.RBQL', test_task);

    let result_doc = await wait_for_new_result_editor(uri);
    assert.strictEqual(result_doc.languageId, 'jsonl');
    let result_lines = result_doc.getText().trim().split(/\r?\n/);
    let parsed_rows = result_lines.map(line => JSON.parse(line));
    assert.deepStrictEqual(parsed_rows, [
        { svc: '[AUTH]', msg: 'token expired' },
        { svc: '[BILLING]', msg: 'retry scheduled' }
    ]);
    log_message('PASS: RBQL Python backend query returned expected JSONL records');
    await sleep(VISUAL_DELAY_MS);
}


async function test_disable_highlighting(test_folder_uri) {
    log_message('Testing Disable Highlighting on orders_dataset.json');
    let uri = vscode.Uri.joinPath(test_folder_uri, 'json_files', 'orders_dataset.json');
    let doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await wait_for_extension_active();

    let tokens_before = await get_semantic_tokens_for_doc(doc);
    let rainbow_before = tokens_before.filter(t => t.type !== AMBIENT_TOKEN_TYPE);
    let dataset_ambient_before = tokens_before.filter(t => t.type === AMBIENT_TOKEN_TYPE && t.line >= 3 && t.line <= 8);
    assert.strictEqual(rainbow_before.length, 16, `Expected 16 highlighted tokens before disable, got ${rainbow_before.length}`);
    assert(dataset_ambient_before.length > 0, `Expected ambient tokens inside dataset lines 3-8 before disable, got ${dataset_ambient_before.length}`);
    await sleep(VISUAL_DELAY_MS);

    await vscode.commands.executeCommand('rainbow-json.Disable');
    await sleep(300);

    let tokens_after = await get_semantic_tokens_for_doc(doc);
    assert.strictEqual(tokens_after.length, 0, `Expected 0 semantic tokens on disabled doc so default syntax returns, got ${tokens_after.length}`);
    log_message('PASS: Disable Highlighting removed rainbow and ambient tokens on orders_dataset.json');
    await sleep(VISUAL_DELAY_MS);

    // Verify Disable only affects the current file and other JSON files remain highlighted.
    let other_uri = vscode.Uri.joinPath(test_folder_uri, 'json_files', 'events_stream.txt');
    let other_doc = await vscode.workspace.openTextDocument(other_uri);
    await vscode.window.showTextDocument(other_doc);
    let other_tokens = await get_semantic_tokens_for_doc(other_doc);
    let other_rainbow_tokens = other_tokens.filter(t => t.type !== AMBIENT_TOKEN_TYPE);
    assert.strictEqual(other_rainbow_tokens.length, 16, `Expected other file events_stream.txt to remain highlighted, got ${other_rainbow_tokens.length}`);
    log_message('PASS: Other file events_stream.txt remained highlighted after disabling orders_dataset.json');
    await sleep(VISUAL_DELAY_MS);
}


async function run() {
    try {
        log_message(`Starting Rainbow JSON integration tests (visual delay: ${VISUAL_DELAY_MS}ms)`);
        assert(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length === 1, 'Expected test.code-workspace with 1 workspace folder');
        let test_folder_uri = vscode.workspace.workspaceFolders[0].uri;

        await test_autodetect_single_object_json(test_folder_uri);
        await test_autodetect_plaintext_jsonl(test_folder_uri);
        await test_no_autodetect_for_config_json(test_folder_uri);
        await test_rbql_js(test_folder_uri);
        await test_rbql_python(test_folder_uri);
        await test_disable_highlighting(test_folder_uri);

        log_message('All Rainbow JSON integration tests passed!');
    } catch (e) {
        log_message('Error: integration tests failed:');
        log_message(String(e));
        log_message(String(e.stack));
        throw e;
    }
}

exports.run = run;
