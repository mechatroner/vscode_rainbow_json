const path = require('path');
const fs = require('fs');
const os = require('os');
const child_process = require('child_process');
const stream = require('stream');

const vscode = require('vscode');

const json_parse = require('./json_parse');
const document_model = require('./json_document_model');
const rainbow_utils = require('./rainbow_utils');
const rbql_json = require('./rbql_core/rbql-js/rbql_json.js');
const rbql = require('./rbql_core/rbql-js/rbql.js');
const autodetect_json_dataset = require('./autodetect_json_dataset');

let rainbow_token_event = null;
let active_token_provider = null;

let per_doc_dataset = new Map(); // Stores per-doc { is_json, has_dataset, dataset_path, keys_to_highlight, document_model } where keys_to_highlight holds reversed (leaf->root) key paths.
let pending_doc_model_updates = new Map(); // Stores fileName -> setTimeout handle for debounced document_model rebuilds.
let disabled_docs = new Set(); // Stores fileNames for which Rainbow JSON highlighting is manually disabled.
let rbql_status_bar_button = null;

const small_doc_model_update_debounce_ms = 300;
const large_doc_model_update_debounce_ms = 3000;
const large_doc_line_count_threshold = 20000;

let client_html_template = null;
let web_extension_uri = null;
let vscode_rbql_script_path = null;


// TODO support highligting of 2D array indices.

// TODO Show path for jsonl and all autodetected files on hover.

// TODO support web mode.


// Start with rainbow2 because rainbow1 has no color.
const rainbow_token_types = ['rainbow2', 'rainbow3', 'rainbow10', 'rainbow8', 'rainbow5', 'rainbow6', 'rainbow9', 'rainbow7'];
const ambient_token_type = 'rainbow4';
const all_token_types = rainbow_token_types.concat(['rainbow1', ambient_token_type]);
const tokens_legend = new vscode.SemanticTokensLegend(all_token_types);

const max_num_keys_to_highlight = rainbow_token_types.length;
const scratch_buf_marker = 'vscode_rbql_scratch';
let rbql_context = null;

let _unit_test_last_warnings = null; // For unit tests only.
let _unit_test_last_rbql_report = null; // For unit tests only.

let wipeout_enforcer_ambient_decoration = null;

// TODO (post MVP): add option to highlight by last key path only.


const preview_window_size = 20;
const is_web_ext = (os.homedir === undefined); // Runs as web extension in browser.

// This `global_state` is persistent across VSCode restarts.
let global_state = null;

let last_rbql_queries = new Map(); // Query history does not replace this structure, it is also used to store partially entered queries for preview window switch.

var debug_log_output_channel = null;

let extension_context = {
    logging_enabled: false,
    logging_next_context_id: 1
};

class RainbowJsonError extends Error {
    constructor(message) {
        super(message);
        this.name = 'RainbowJsonError';
    }
}


class AssertionError extends Error {}

function assert(condition, message=null) {
    if (!condition) {
        if (!message) {
            message = 'Assertion error';
        }
        throw new AssertionError(message);
    }
}


class StackContextLogWrapper {
    // Use class instead of pure function to avoid passing context name and checking if logging is enabled in the config in each call.
    constructor(context_name, caller_context_id=null) {
        this.context_name = context_name;
        this.logging_enabled = extension_context.logging_enabled;
        this.context_id = caller_context_id === null ? extension_context.logging_next_context_id : caller_context_id;
        extension_context.logging_next_context_id += 1;
    }

    log_doc_event(event_name, vscode_doc=null) {
        if (!this.logging_enabled)
            return;
        try {
            let full_event = `CID:${this.context_id}, ${this.context_name}:${event_name}`;
            if (vscode_doc) {
                full_event = `${full_event}, doc_lang:${vscode_doc.languageId}`;
                if (vscode_doc.uri) {
                    let str_uri = vscode_doc.uri.toString(/*skipEncoding=*/true);
                    full_event = `${full_event}, doc_uri:${str_uri}`;
                }
            } else {
                full_event = `${full_event}, no_doc:1`;
            }
            // Use "info" level because logging is flag-guarded by the extension-level setting.
            debug_log_output_channel.info(full_event);
        } catch (_error) {
            console.error(`Rainbow JSON: Unexpected log failure. ${this.context_name}:${this.event_name}`);
            return;
        }
    }

    log_simple_event(event_name) {
        if (!this.logging_enabled)
            return;
        try {
            let full_event = `CID:${this.context_id}, ${this.context_name}:${event_name}`;
            debug_log_output_channel.info(full_event);
        } catch (_error) {
            console.error(`Rainbow JSON: Unexpected log failure. ${this.context_name}:${this.event_name}`);
            return;
        }
    }
}


function parse_json_string_as_stream(text) {
    let balancing_iterator = new rbql_json.BalancingIterator();
    balancing_iterator.add_fragment(text);
    let records = [];
    while (!balancing_iterator.empty()) {
        records.push(balancing_iterator.advance());
    }
    balancing_iterator.finish();
    return records;
}


function full_doc_parse(vscode_doc) {
    let doc_text = vscode_doc.getText();
    try {
        let root_object = JSON.parse(doc_text);
        if (root_object !== Object(root_object)) {
            return { is_single_object: false, root_object: null, stream_records: [root_object], default_nested_path: null };
        }
        let default_nested_path = [];
        if (!Array.isArray(root_object)) {
            let config = vscode.workspace.getConfiguration('rainbow-json');
            let min_frequency = config.get('autohighlight_key_frequency', 2);
            let min_keys_count = config.get('autohighlight_min_keys_count', 2);
            let detected_path = autodetect_json_dataset.autodetect_dataset(root_object, min_frequency, min_keys_count);
            if (detected_path !== null) {
                default_nested_path = detected_path;
            }
        }
        return { is_single_object: true, root_object: root_object, stream_records: null, default_nested_path: default_nested_path };
    } catch (e) {
        // Not a single JSON object/array, proceed with stream mode.
    }
    let records = parse_json_string_as_stream(doc_text);
    return { is_single_object: false, root_object: null, stream_records: records, default_nested_path: null };
}


// The main purpose of this class is to map doc_id -> parsed document data for RBQL preview.
// It does full doc parsing which can be expensive so we only do this when RBQL interface requested and only if document was updated.
class FullDocRecordCache {
    constructor() {
        this.doc_records = new Map();
    }
    get_parsed_document(vscode_doc) {
        let file_name = vscode_doc.fileName;
        if (!file_name) {
            return null;
        }
        let cache_entry = this.doc_records.get(file_name);
        if (!cache_entry || cache_entry.version != vscode_doc.version) {
            let parsed = full_doc_parse(vscode_doc);
            cache_entry = {
                version: vscode_doc.version,
                is_single_object: parsed.is_single_object,
                root_object: parsed.root_object,
                stream_records: parsed.stream_records,
                default_nested_path: parsed.default_nested_path
            };
            this.doc_records.set(file_name, cache_entry);
        }
        return cache_entry;
    }
}

let rbql_preview_records_cache = new FullDocRecordCache();

function extend_range_by_margin(vscode, doc, range, margin) {
    let begin_line = Math.max(0, range.start.line - margin);
    let end_line_inclusive = Math.min(doc.lineCount - 1, range.end.line + margin);
    return new vscode.Range(begin_line, range.start.character, end_line_inclusive, range.end.character);
}


function show_single_line_error(error_msg) {
    var active_window = vscode.window;
    if (!active_window)
        return;
    // Do not "await" error messages because the promise gets resolved only on error dismissal.
    active_window.showErrorMessage(error_msg);
}


function parse_document_range(vscode, doc, range) {
    let lines = [];
    let line_nums = [];
    let begin_line = Math.max(0, range.start.line);
    let end_line = Math.min(doc.lineCount, range.end.line + 1);
    for (let lnum = begin_line; lnum < end_line; lnum++) {
        let line_text = doc.lineAt(lnum).text;
        lines.push(line_text);
        line_nums.push(lnum);
    }
    return [lines, line_nums];
}


function is_supported_language(language_id) {
    return language_id == 'json' || language_id == 'jsonl' || language_id == 'plaintext';
}


function get_keys_to_highlight(document) {
    if (!document.fileName) {
        return [];
    }
    if (!per_doc_dataset.has(document.fileName)) {
        autodetect_and_cache_highlight_keys(document);
    }
    let doc_dataset = per_doc_dataset.get(document.fileName);
    let keys_to_highlight = doc_dataset ? doc_dataset.keys_to_highlight : null;
    if (!keys_to_highlight || !keys_to_highlight.length) {
        return [];
    }
    // Reverse from root -> leaf to leaf -> root so that we can do prefix matching more naturally.
    return keys_to_highlight.map(path => rainbow_utils.get_path_signature(path));
}


function push_ambient_tokens_between_positions(document, ambientTokenType, lastPushedPosition, currentPosition, wipeout_range, builder, ambient_ranges) {
    if (!wipeout_range) {
        return;
    }
    let start_pos = lastPushedPosition.isBefore(wipeout_range.start) ? wipeout_range.start : lastPushedPosition;
    let end_pos = currentPosition.isAfter(wipeout_range.end) ? wipeout_range.end : currentPosition;
    // Nothing to push if positions are the same or end is before start
    if (end_pos.isBeforeOrEqual(start_pos)) {
        return;
    }

    if (start_pos.line === end_pos.line) {
        let range = new vscode.Range(start_pos, end_pos);
        builder.push(range, ambientTokenType);
        ambient_ranges.push(range);
        return;
    }
    // Multi-line - push token for remainder of first line
    let firstLineText = document.lineAt(start_pos.line).text;
    if (start_pos.character < firstLineText.length) {
        let range = new vscode.Range(start_pos, new vscode.Position(start_pos.line, firstLineText.length));
        builder.push(range, ambientTokenType);
        ambient_ranges.push(range);
    }

    // Push tokens for intermediate full lines
    for (let line = start_pos.line + 1; line < end_pos.line; line++) {
        let lineText = document.lineAt(line).text;
        if (lineText.length > 0) {
            let range = new vscode.Range(line, 0, line, lineText.length);
            builder.push(range, ambientTokenType);
            ambient_ranges.push(range);
        }
    }

    // Push token for beginning of last line
    if (end_pos.character > 0) {
        let range = new vscode.Range(end_pos.line, 0, end_pos.line, end_pos.character);
        builder.push(range, ambientTokenType);
        ambient_ranges.push(range);
    }
}


// Emits a rainbow semantic token for node if its path matches keys_to_highlight, filling preceding gaps with ambient tokens.
// Signature:
// * keys_to_highlight:  string[]
// * node:               json_parse.RainbowJsonNode
// * current_path:       string[]
// * lastPushedPosition: vscode.Position
// * wipeout_range:      vscode.Range|null
// * builder:            vscode.SemanticTokensBuilder
// * ambient_ranges:     vscode.Range[]
function push_current_node(document, keys_to_highlight, node, current_path, lastPushedPosition, wipeout_range, builder, ambient_ranges) {
    let current_path_signature = rainbow_utils.get_path_signature(current_path.slice().reverse());
    let highlight_index = 0;
    for (highlight_index = 0; highlight_index < keys_to_highlight.length; highlight_index++) {
        if (keys_to_highlight[highlight_index] && keys_to_highlight[highlight_index].startsWith(current_path_signature)) {
            break;
        }
    }
    if (highlight_index >= keys_to_highlight.length) {
        return lastPushedPosition;
    }
    let token_type = rainbow_token_types[highlight_index % rainbow_token_types.length];
    let start_line = node.parent_key_position.line;
    let end_line = start_line;
    let start_col = node.parent_key_position.character;
    let end_col = start_col + node.raw_parent_key.length;
    if (node.node_type === 'SCALAR' && node.value !== null) {
        // For scalar nodes highlight the whole key-value pair.
        end_line = node.end_position.line;
        end_col = node.end_position.character;
    }
    let current_range_start = new vscode.Position(start_line, start_col);
    let current_range_end = new vscode.Position(end_line, end_col);
    push_ambient_tokens_between_positions(document, ambient_token_type, lastPushedPosition, current_range_start, wipeout_range, builder, ambient_ranges);
    let current_range = new vscode.Range(current_range_start, current_range_end);
    builder.push(current_range, token_type);
    return current_range_end;
}

// Returns the root-to-object quoted object key path using doc_model so partial viewport slices keep exact ancestor context.
function get_initial_quoted_key_path(doc_model, document_version, full_object) {
    // Verify document_version matches just in case, even though handle_doc_change is expected to invalidate/update the model on edit.
    if (!doc_model || doc_model.document_version !== document_version || !full_object.start_position) {
        return [];
    }
    let event_idx = doc_model.get_object_start_event_index_at_position(full_object.start_position);
    if (event_idx === null) {
        return [];
    }
    let path_node = doc_model.reverse_events[event_idx].path_node;
    if (!path_node) {
        return [];
    }
    return path_node.toArray().filter(is_string_path_part).map(part => JSON.stringify(part));
}


// Recursively traverses a parsed JSON node tree and pushes semantic tokens for all matching highlighted keys.
// Signature:
// * keys_to_highlight:  string[]
// * node:               json_parse.RainbowJsonNode
// * path:               string[]
// * lastPushedPosition: vscode.Position
// * wipeout_range:      vscode.Range|null
// * builder:            vscode.SemanticTokensBuilder
// * ambient_ranges:     vscode.Range[]
function push_node_tokens(document, keys_to_highlight, node, path, lastPushedPosition, wipeout_range, builder, ambient_ranges) {
    path = path.slice();
    if (node.raw_parent_key) { // Arrays elements don't have raw_parent_key, so path doesn't change which is exactly what is needed.
        path.push(node.raw_parent_key);
        lastPushedPosition = push_current_node(document, keys_to_highlight, node, path, lastPushedPosition, wipeout_range, builder, ambient_ranges);
    }
    for (let child of node.children) {
        lastPushedPosition = push_node_tokens(document, keys_to_highlight, child, path, lastPushedPosition, wipeout_range, builder, ambient_ranges);
    }
    return lastPushedPosition;
}


function get_dataset_range_for_doc(document, dataset_path, parsed_full_objects, parsing_range) {
    let root_node = null;
    if (parsing_range.start.line === 0 && parsing_range.end.line >= document.lineCount - 1 && parsed_full_objects.length === 1) {
        root_node = parsed_full_objects[0];
    } else {
        let [all_lines, all_line_nums] = parse_document_range(vscode, document, new vscode.Range(0, 0, document.lineCount, 0));
        try {
            let all_full_objects = json_parse.parse_json_objects(all_lines, all_line_nums);
            if (all_full_objects.length === 1) {
                root_node = all_full_objects[0];
            }
        } catch (_e) {
            return null;
        }
    }
    if (!root_node) {
        return null;
    }
    let target_node = rainbow_utils.find_node_by_path(root_node, dataset_path);
    if (!target_node || !target_node.start_position || !target_node.end_position) {
        return null;
    }
    return new vscode.Range(
        target_node.start_position.line,
        target_node.start_position.character,
        target_node.end_position.line,
        target_node.end_position.character + 1
    );
}


// Computes the range within parsing_range where default JSON syntax highlighting should be wiped out, or null to keep default syntax everywhere.
function get_wipeout_range(document, parsed_full_objects, parsing_range) {
    let config = vscode.workspace.getConfiguration('rainbow-json');
    let default_json_syntax = config.get('default_json_syntax', 'external');
    let doc_dataset = document.fileName ? per_doc_dataset.get(document.fileName) : null;
    let has_nested_dataset = Boolean(doc_dataset && doc_dataset.dataset_path && doc_dataset.dataset_path.length);
    if (default_json_syntax === 'always') {
        return null;
    }
    if (default_json_syntax === 'never' || !has_nested_dataset) {
        // Streams, JSONL, root-level arrays, or manually toggle-highlighted non-dataset files have no "outside".
        // TODO consider determining an enclosing dataset node when feasible for manually toggle-highlighted keys.
        return parsing_range;
    }
    // Default: 'external' — only wipe out default syntax inside nested single-object datasets.
    let dataset_range = null;
    if (doc_dataset.dataset_range !== undefined && doc_dataset.dataset_range_version === document.version) {
        dataset_range = doc_dataset.dataset_range;
    } else {
        dataset_range = get_dataset_range_for_doc(document, doc_dataset.dataset_path, parsed_full_objects, parsing_range);
        if (dataset_range !== null) {
            doc_dataset.dataset_range = dataset_range;
            doc_dataset.dataset_range_version = document.version;
        }
    }
    return dataset_range ? (parsing_range.intersection(dataset_range) || null) : parsing_range;
}


function get_active_editor() {
    var active_window = vscode.window;
    if (!active_window)
        return null;
    var active_editor = active_window.activeTextEditor;
    if (!active_editor)
        return null;
    return active_editor;
}


function get_active_doc(active_editor=null) {
    if (!active_editor)
        active_editor = get_active_editor();
    if (!active_editor)
        return null;
    var active_doc = active_editor.document;
    if (!active_doc)
        return null;
    return active_doc;
}


function is_active_doc(vscode_doc) {
    let active_doc = get_active_doc();
    return Boolean(active_doc && active_doc.uri && vscode_doc && vscode_doc.uri && active_doc.uri.toString() == vscode_doc.uri.toString());
}


function show_rbql_status_bar_button() {
    if (!rbql_status_bar_button) {
        rbql_status_bar_button = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
    }
    rbql_status_bar_button.text = 'Query';
    rbql_status_bar_button.tooltip = 'Click to run SQL-like RBQL query';
    rbql_status_bar_button.command = 'rainbow-json.RBQL';
    rbql_status_bar_button.show();
}


function hide_rbql_status_bar_button() {
    if (rbql_status_bar_button) {
        rbql_status_bar_button.hide();
    }
}


function set_is_json_context(is_json) {
    vscode.commands.executeCommand('setContext', 'rainbow-json.isJson', is_json);
}


function update_active_doc_ui(vscode_doc, logging_context_id=null) {
    if (!is_eligible_doc(vscode_doc) || !is_supported_language(vscode_doc.languageId)) {
        hide_rbql_status_bar_button();
        set_is_json_context(false);
        return;
    }
    // Documents already loaded before activation completes (e.g. split panes on startup or opening
    // multiple files at once) won't fire onDidOpenTextDocument, and onDidChangeActiveTextEditor
    // runs before semantic tokenization — lazily autodetect on cache miss so the Query button still appears.
    if (!per_doc_dataset.has(vscode_doc.fileName)) {
        autodetect_and_cache_highlight_keys(vscode_doc, logging_context_id);
    }
    let doc_dataset = per_doc_dataset.get(vscode_doc.fileName);
    set_is_json_context(Boolean(doc_dataset && doc_dataset.is_json));
    if (doc_dataset && doc_dataset.has_dataset) {
        show_rbql_status_bar_button();
    } else {
        hide_rbql_status_bar_button();
    }
}


class RainbowTokenProvider {
    // We don't utilize typescript `implement` interface keyword, because TS doesn't seem to be exporting interfaces to JS (unlike classes).
    constructor() {
        this._on_did_change_semantic_tokens = new vscode.EventEmitter();
        this.onDidChangeSemanticTokens = this._on_did_change_semantic_tokens.event;
    }

    refresh() {
        this._on_did_change_semantic_tokens.fire();
    }

    dispose() {
        this._on_did_change_semantic_tokens.dispose();
    }

    async provideDocumentRangeSemanticTokens(document, range, _token) {
        // TODO re-evaluate error-handling strategy to make sure it is sensible.
        if (!is_supported_language(document.languageId)) {
            return null;
        }
        let keys_to_highlight = get_keys_to_highlight(document);

        let ambient_ranges = [];

        const builder = new vscode.SemanticTokensBuilder(tokens_legend);

        // Early return if highlighting is disabled for this document or no non-null keys to highlight
        if (disabled_docs.has(document.fileName) || !keys_to_highlight.length || keys_to_highlight.every(k => k === null)) {
            set_ambient_decorations_for_doc(document, []); // Passing [] clears existing ambient decorations.
            return builder.build();
        }

        let parsing_range = extend_range_by_margin(vscode, document, range, 100);
        let [lines, line_nums] = parse_document_range(vscode, document, parsing_range);
        let full_objects;
        try {
            full_objects = json_parse.parse_json_objects(lines, line_nums);
        } catch (e) {
            // If parsing fails, return empty tokens
            return builder.build();
        }
        let doc_dataset = document.fileName ? per_doc_dataset.get(document.fileName) : null;
        let doc_model = doc_dataset ? doc_dataset.document_model : null;
        let wipeout_range = get_wipeout_range(document, full_objects, parsing_range);
        let lastPushedPosition = parsing_range.start;
        for (let full_object of full_objects) {
            let initial_path = get_initial_quoted_key_path(doc_model, document.version, full_object);
            // TODO consider passing extracted lines array instead of document itself or consider not extracting lines in the first place.
            lastPushedPosition = push_node_tokens(document, keys_to_highlight, full_object, initial_path, lastPushedPosition, wipeout_range, builder, ambient_ranges);
        }
        push_ambient_tokens_between_positions(document, ambient_token_type, lastPushedPosition, parsing_range.end, wipeout_range, builder, ambient_ranges);

        // In addition to using ambient semantic tokens to erase all default json highlighting we also use ambient decorations mechanism below.
        // So in a way we have ambient color enforcement with some redundancy (because when we do decoration enforcement ambient tokens are not necessary and "should" be replaced with decoration color anyway).
        // Another thing to note is that decorations have a different ambient color than semantic tokens.
        // Decorations always overpower semantic tokens and even rainbow built-in bracket-level highlighting, so this just wipes out all non-rainbow colors.
        set_ambient_decorations_for_doc(document, ambient_ranges);

        return builder.build();
    }
}


// Sets ambient wipeout decorations on the active editor if it displays document; passing an empty array clears all existing ambient decorations.
function set_ambient_decorations_for_doc(document, ranges) {
    let active_editor = get_active_editor();
    if (active_editor && active_editor.document === document && wipeout_enforcer_ambient_decoration) {
        active_editor.setDecorations(wipeout_enforcer_ambient_decoration, ranges);
    }
}


function ensure_ambient_decoration() {
    if (!wipeout_enforcer_ambient_decoration) {
        wipeout_enforcer_ambient_decoration = vscode.window.createTextEditorDecorationType({ color: new vscode.ThemeColor('editor.foreground') });
    }
}


function reregister_semantic_token_provider() {
    // Some themes can disable semantic highlighting e.g. "Tokyo Night" https://marketplace.visualstudio.com/items?itemName=enkia.tokyo-night, so we explicitly override the default setting in "configurationDefaults" section of package.json.
    // Conflict with some other extensions might also cause semantic highlighting to completely fail (although this could be caused by the theme issue described above), see https://github.com/mechatroner/vscode_rainbow_csv/issues/149.
    ensure_ambient_decoration();
    let token_provider = new RainbowTokenProvider();
    if (rainbow_token_event !== null) {
        rainbow_token_event.dispose();
    }
    if (active_token_provider !== null) {
        active_token_provider.dispose();
    }
    active_token_provider = token_provider;
    // TODO handle jsonc - needs parser adjustment. Also add jsonc to "configurationDefaults":"editor.semanticHighlighting.enabled" list.
    let document_selector = [{ language: "json" }, { language: "jsonl" }, { language: "plaintext" }];
    rainbow_token_event = vscode.languages.registerDocumentRangeSemanticTokensProvider(document_selector, token_provider, tokens_legend);
}


function disable_dynamic_semantic_tokenization() {
    if (rainbow_token_event !== null) {
        rainbow_token_event.dispose();
        rainbow_token_event = null;
    }
    if (active_token_provider !== null) {
        active_token_provider.dispose();
        active_token_provider = null;
    }
    if (wipeout_enforcer_ambient_decoration) {
        wipeout_enforcer_ambient_decoration.dispose();
        wipeout_enforcer_ambient_decoration = null;
    }
}


function enable_highlighting_for_active_doc() {
    let active_doc = get_active_doc();
    if (!active_doc || !active_doc.fileName) {
        return;
    }
    disabled_docs.delete(active_doc.fileName);
    reregister_semantic_token_provider();
}


function disable_highlighting_for_active_doc() {
    let active_doc = get_active_doc();
    if (!active_doc || !active_doc.fileName) {
        return;
    }
    disabled_docs.add(active_doc.fileName);
    set_ambient_decorations_for_doc(active_doc, []); // Passing [] clears existing ambient decorations.
    // Re-registering the semantic tokens provider forces VS Code to immediately re-tokenize open editors:
    // active_doc now returns empty tokens (since it is in disabled_docs), while other open files stay highlighted.
    reregister_semantic_token_provider();
}


function find_key_path_at_position(node, position, current_path) {
    current_path = current_path.slice();
    if (node.raw_parent_key) {
        current_path.push(node.raw_parent_key);
        let parent_key_range = node.getParentKeyRange();
        if (parent_key_range && parent_key_range.contains(position)) {
            return current_path;
        }

        // For scalar nodes, also check if position is within the value
        if (node.node_type === 'SCALAR') {
            let scalar_range = node.getValueRange();
            if (scalar_range && scalar_range.contains(position)) {
                return current_path;
            }
        }
    }

    // Recursively check children
    for (let child of node.children) {
        let result = find_key_path_at_position(child, position, current_path);
        if (result) {
            return result;
        }
    }

    return null;
}


function get_key_path_at_cursor(document, position) {
    let [lines, line_nums] = parse_document_range(vscode, document, new vscode.Range(0, 0, document.lineCount, 0));
    let full_objects;
    try {
        full_objects = json_parse.parse_json_objects(lines, line_nums);
    } catch (_e) {
        return null;
    }

    for (let full_object of full_objects) {
        let path = find_key_path_at_position(full_object, position, []);
        if (path) {
            return path;
        }
    }
    return null;
}


function toggle_key_highlight(document, key_path) {
    if (!document.fileName) {
        vscode.window.showErrorMessage('Cannot toggle highlight: document has no file name');
        return;
    }

    let reversed_path = key_path.slice().reverse();

    if (!per_doc_dataset.has(document.fileName)) {
        per_doc_dataset.set(document.fileName, { is_json: true, has_dataset: false, dataset_path: null, keys_to_highlight: [], document_model: null });
    }

    let keys_list = per_doc_dataset.get(document.fileName).keys_to_highlight;
    let target_key_path_signature = rainbow_utils.get_path_signature(reversed_path);

    // Check if path already exists
    let existing_index = keys_list.findIndex(existing => rainbow_utils.get_path_signature(existing) === target_key_path_signature);

    if (existing_index !== -1) {
        // Remove key by replacing it with null instead of removing from the list - this preserves consistency of color mapping for other keys.
        keys_list[existing_index] = null;
    } else {
        let first_null_index = 0;
        while (first_null_index < keys_list.length) {
            if (keys_list[first_null_index] === null) {
                break;
            }
            first_null_index += 1;
        }
        if (first_null_index < keys_list.length) {
            keys_list[first_null_index] = reversed_path;
        } else if (first_null_index >= max_num_keys_to_highlight) {
            vscode.window.showErrorMessage(`Too many keys selected (max ${max_num_keys_to_highlight}). Remove some keys first.`);
            return;
        } else {
            keys_list.push(reversed_path);
        }
    }

    // Trigger re-tokenization by refreshing semantic tokens
    // This is done by re-registering the provider which forces a refresh
    disabled_docs.delete(document.fileName);
    reregister_semantic_token_provider();
}


async function load_resource_file_for_web(extension_uri, resource_path) {
    let resource_uri = vscode.Uri.joinPath(extension_uri, resource_path);
    let bytes = await vscode.workspace.fs.readFile(resource_uri);
    // Using TextDecoder because it should work fine in web extension.
    return new TextDecoder().decode(bytes);
}


async function load_resource_file_universal(resource_path) {
    let resource_data = await load_resource_file_for_web(web_extension_uri, resource_path);
    return resource_data;
}


function adjust_webview_paths(preview_panel, client_html, paths_list) {
    for (const local_path of paths_list) {
        let adjusted_webview_url = preview_panel.webview.asWebviewUri(vscode.Uri.joinPath(web_extension_uri, local_path));
        client_html = client_html.replace(`src="${local_path}"`, `src="${adjusted_webview_url}"`);
    }
    return client_html;
}


function sample_preview_records_from_context(rbql_context, dst_message, preview_window_size) {
    let parsed_doc = null;
    try {
        parsed_doc = rbql_preview_records_cache.get_parsed_document(rbql_context.input_document);
    } catch (e) {
        dst_message.preview_sampling_error = e.message;
        return;
    }
    if (!parsed_doc) {
        dst_message.preview_sampling_error = 'Unable to read input document';
        return;
    }

    if (rbql_context.nested_table_path_parts === undefined) {
        let doc_dataset = per_doc_dataset.get(rbql_context.input_document_path);
        if (parsed_doc.is_single_object && doc_dataset && doc_dataset.has_dataset && doc_dataset.dataset_path !== null) {
            rbql_context.nested_table_path_parts = doc_dataset.dataset_path;
        } else {
            rbql_context.nested_table_path_parts = parsed_doc.default_nested_path;
        }
    }

    dst_message.is_single_object = parsed_doc.is_single_object;
    dst_message.nested_table_path_str = parsed_doc.is_single_object ? rainbow_utils.format_nested_path_for_rbql_preview_ui(rbql_context.nested_table_path_parts) : '';

    let records = [];
    let is_array = false;
    let is_kv = false;
    if (parsed_doc.is_single_object) {
        try {
            let target_container = rainbow_utils.descend_into_nested_container(parsed_doc.root_object, rbql_context.nested_table_path_parts);
            if (Array.isArray(target_container)) {
                records = target_container;
                is_array = true;
            } else {
                records = Object.entries(target_container);
                is_kv = true;
            }
        } catch (e) {
            dst_message.preview_sampling_error = e.message;
            return;
        }
    } else {
        records = parsed_doc.stream_records;
    }

    rbql_context.requested_start_record = Math.max(0, Math.min(rbql_context.requested_start_record, records.length - preview_window_size));
    let preview_records = records.slice(rbql_context.requested_start_record, rbql_context.requested_start_record + preview_window_size);
    dst_message.is_array = is_array;
    dst_message.is_kv = is_kv;
    dst_message.preview_records = preview_records;
    dst_message.actual_start_record = rbql_context.requested_start_record;
}


function file_path_to_query_key(file_path) {
    return (file_path && file_path.indexOf(scratch_buf_marker) != -1) ? scratch_buf_marker : file_path;
}


function get_from_global_state(key, default_value) {
    // Load KV pair from the "global state" which is persistent across VSCode restarts.
    if (global_state) {
        var value = global_state.get(key);
        if (value !== null && value !== undefined)
            return value;
    }
    return default_value;
}


async function save_to_global_state(key, value) {
    // Save KV pair to the "global state" which is persistent across VSCode restarts.
    if (global_state && key) {
        await global_state.update(key, value);
        return true;
    }
    return false;
}


async function update_query_history(query) {
    let history_list = get_from_global_state('rbql_query_history', []);
    let old_index = history_list.indexOf(query);
    if (old_index != -1) {
        history_list.splice(old_index, 1);
    } else if (history_list.length >= 20) {
        history_list.splice(0, 1);
    }
    history_list.push(query);
    await save_to_global_state('rbql_query_history', history_list);
}


// In node there is no standard way to create a writable stream backed by a string, so we use this ad-hoc implementation.
function PseudoWritable() {
    this.data_chunks = [];
    this.encoding = 'utf-8';
    this.unused_error_callback = null;

    this.setDefaultEncoding = function(encoding) {
        this.encoding = encoding;
    };

    this.write = function(data) {
        this.data_chunks.push(data);
    };

    this.get_data = function() {
        return Buffer.from(this.data_chunks.join(''), this.encoding);
    };

    this.get_text = function() {
        return this.data_chunks.join('');
    };

    this.on = function(msg_type, _unused_error_callback) {
        assert(msg_type === 'error');
    };
}


function read_user_init_code(rbql_init_source_path) {
    return fs.readFileSync(rbql_init_source_path, 'utf-8');
}


async function rbql_query_web(query_text, input_document, unwrap_input, wrap_output, pretty_print, nested_table_path_parts, output_warnings) {
    let user_init_code = '';
    let default_init_source_path = path.join(os.homedir(), '.rbql_init_source.js');
    if (!is_web_ext && fs.existsSync(default_init_source_path)) {
        user_init_code = read_user_init_code(default_init_source_path);
    }
    let join_tables_registry = null;
    let output_stream = new PseudoWritable();
    let input_stream = stream.Readable.from([input_document.getText()]);
    let input_iterator = null;
    if (nested_table_path_parts !== null && nested_table_path_parts !== undefined) {
        input_iterator = new rbql_json.NestedTableJsonIterator(input_stream, nested_table_path_parts);
    } else {
        input_iterator = new rbql_json.StreamingJsonIterator(input_stream, unwrap_input);
    }
    let close_output_on_finish = false;
    let pretty_indent = pretty_print ? 4 : null;
    let output_writer = new rbql_json.JsonWriter(output_stream, close_output_on_finish, '\n', pretty_indent, wrap_output);
    await rbql.query(query_text, input_iterator, output_writer, output_warnings, join_tables_registry, user_init_code);
    return output_stream.get_text();
}


async function show_warnings(warnings) {
    _unit_test_last_warnings = [];
    if (!warnings || !warnings.length)
        return;
    var active_window = vscode.window;
    if (!active_window)
        return null;
    for (var i = 0; i < warnings.length; i++) {
        // Do not "await" warning messages because the promise gets resolved only on warning dismissal.
        active_window.showWarningMessage('RBQL warning: ' + warnings[i]);
    }
    _unit_test_last_warnings = warnings;
}


async function handle_rbql_result_file_web(text_doc, warnings) {
    try {
        await vscode.window.showTextDocument(text_doc);
    } catch (_error) {
        show_single_line_error('Unable to open RBQL result document');
        return;
    }
    await show_warnings(warnings);
}


function command_async_wrapper(cmd, args, stdin_text=null) {
    return new Promise(function(resolve, reject) {
        let stdout_data = '';
        let stderr_data = '';
        let spawn_env = Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' });
        let child = child_process.spawn(cmd, args, { windowsHide: true, env: spawn_env });
        child.stdout.on('data', function(data) {
            stdout_data += data.toString('utf8');
        });
        child.stderr.on('data', function(data) {
            stderr_data += data.toString('utf8');
        });
        child.on('close', function(code) {
            resolve({ exit_code: code, stdout: stdout_data, stderr: stderr_data });
        });
        child.on('error', function(err) {
            reject(err);
        });
        child.stdin.on('error', function(_err) {
            // Ignore EPIPE if Python exits early before reading stdin.
        });
        if (stdin_text !== null && stdin_text !== undefined) {
            child.stdin.end(stdin_text, 'utf8');
        } else {
            child.stdin.end();
        }
    });
}


async function run_python_and_parse_output(cmd, args, stdin_text=null) {
    let execution_result = null;
    let spawn_error = null;
    try {
        execution_result = await command_async_wrapper(cmd, args, stdin_text);
    } catch (error) {
        spawn_error = error;
    }

    // On Windows, Python 3 is often installed as "python" rather than "python3",
    // or "python3" can invoke the Microsoft Store alias (exit code 9009 with empty stdout).
    let should_retry_with_python = false;
    if (cmd == 'python3') {
        if (spawn_error && spawn_error.code == 'ENOENT') {
            should_retry_with_python = true;
        } else if (execution_result && process.platform == 'win32' && execution_result.exit_code == 9009 && !execution_result.stdout) {
            should_retry_with_python = true;
        }
    }
    if (should_retry_with_python) {
        spawn_error = null;
        execution_result = null;
        try {
            execution_result = await command_async_wrapper('python', args, stdin_text);
        } catch (error) {
            spawn_error = error;
        }
    }

    if (spawn_error) {
        let error_details = spawn_error ? spawn_error.name + ': ' + spawn_error.message : '';
        let error_msg = 'Something went wrong.\nMake sure you have python3 installed and added to the PATH variable in your OS.\nOr you can use RBQL with JavaScript instead - it should work out of the box\nDetails:\n' + error_details;
        return { error_type: 'Integration', error_msg: error_msg, invocation_error: 1 };
    }

    let json_report = execution_result.stdout;
    if (execution_result.exit_code !== 0 || !json_report) {
        let error_msg = execution_result.stderr || json_report || `Python process exited with code ${execution_result.exit_code}`;
        return { error_type: 'Integration', error_msg: error_msg };
    }
    try {
        return JSON.parse(json_report);
    } catch (_e) {
        let error_msg = execution_result.stderr || 'Unable to parse JSON report';
        return { error_type: 'Integration', error_msg: error_msg };
    }
}


function make_temp_rbql_output_path() {
    let unique_suffix = `${Date.now()}_${process.pid}_${Math.floor(Math.random() * 1000000)}`;
    return path.join(os.tmpdir(), `vscode_rainbow_json_rbql_${unique_suffix}.json`);
}


async function rbql_query_python(query_text, input_document, input_path, unwrap_input, wrap_output, pretty_print, nested_table_path_parts, integration_test_options=null) {
    let script_path = vscode_rbql_script_path || path.join(__dirname, 'rbql_core', 'vscode_rbql.py');
    let temp_output_path = make_temp_rbql_output_path();
    let python_cmd = integration_test_options && integration_test_options.hasOwnProperty('python_cmd') ? integration_test_options['python_cmd'] : 'python3';
    let cmd_safe_query = Buffer.from(query_text, 'utf-8').toString('base64');
    let args = [script_path, cmd_safe_query, temp_output_path];

    let use_stdin = input_document.isDirty || !input_document.uri || input_document.uri.scheme != 'file';
    let stdin_text = null;
    if (use_stdin) {
        stdin_text = input_document.getText();
    } else {
        args.push('--input_path', input_path);
    }
    if (unwrap_input) {
        args.push('--unwrap_input');
    }
    if (wrap_output) {
        args.push('--wrap_output');
    }
    if (pretty_print) {
        args.push('--pretty_indent', '4');
    }
    if (nested_table_path_parts !== null && nested_table_path_parts !== undefined) {
        let encoded_path_parts = Buffer.from(JSON.stringify(nested_table_path_parts), 'utf-8').toString('base64');
        args.push('--nested_table_path_parts', encoded_path_parts);
    }

    try {
        let execution_result = await run_python_and_parse_output(python_cmd, args, stdin_text);
        if (execution_result.hasOwnProperty('error_type') || execution_result.hasOwnProperty('error_msg')) {
            return { error_type: execution_result.error_type, error_msg: execution_result.error_msg };
        }
        let result_content = fs.readFileSync(temp_output_path, 'utf8');
        return { result_content: result_content, warnings: execution_result.warnings || [] };
    } catch (e) {
        return { error_type: 'Integration', error_msg: e.message };
    } finally {
        try {
            if (fs.existsSync(temp_output_path)) {
                fs.unlinkSync(temp_output_path);
            }
        } catch (_e) {
            // Ignore cleanup errors for temp file.
        }
    }
}


async function run_rbql_query(webview, input_path, backend_language, rbql_query, unwrap_input, wrap_output, pretty_print, nested_table_path_parts, integration_test_options=null) {
    let log_wrapper = new StackContextLogWrapper('run-rbql-query');
    log_wrapper.log_simple_event('start');
    last_rbql_queries.set(file_path_to_query_key(input_path), rbql_query);

    let output_language = wrap_output ? 'json' : 'jsonl';
    if (backend_language == 'js') {
        log_wrapper.log_simple_event('using js backend');
        let warnings = [];
        let result_doc = null;
        try {
            log_wrapper.log_simple_event('using web mode');
            let result_content = await rbql_query_web(rbql_query, rbql_context.input_document, unwrap_input, wrap_output, pretty_print, nested_table_path_parts, warnings);
            let output_doc_cfg = {content: result_content, language: output_language};
            result_doc = await vscode.workspace.openTextDocument(output_doc_cfg);
            await send_report_to_webview(webview, null, null);
            await handle_rbql_result_file_web(result_doc, warnings);
            log_wrapper.log_simple_event('finished OK');
        } catch (e) {
            let [error_type, error_msg] = rbql.exception_to_error_info(e);
            log_wrapper.log_simple_event('finished with error');
            await send_report_to_webview(webview, error_type, error_msg);
            return;
        }
    } else {
        log_wrapper.log_simple_event('using python backend');
        if (is_web_ext) {
            await send_report_to_webview(webview, 'Env error', 'Unable to run: Python backend is not supported in web mode');
            return;
        }
        let py_result = await rbql_query_python(rbql_query, rbql_context.input_document, input_path, unwrap_input, wrap_output, pretty_print, nested_table_path_parts, integration_test_options);
        if (py_result.hasOwnProperty('error_type') || py_result.hasOwnProperty('error_msg')) {
            log_wrapper.log_simple_event('finished with error');
            await send_report_to_webview(webview, py_result.error_type, py_result.error_msg);
            return;
        }
        try {
            let output_doc_cfg = {content: py_result.result_content, language: output_language};
            let result_doc = await vscode.workspace.openTextDocument(output_doc_cfg);
            await send_report_to_webview(webview, null, null);
            await handle_rbql_result_file_web(result_doc, py_result.warnings);
            log_wrapper.log_simple_event('finished OK');
        } catch (e) {
            log_wrapper.log_simple_event('finished with error');
            await send_report_to_webview(webview, 'Integration', e.message);
        }
    }
}


async function send_report_to_webview(webview, error_type, error_msg) {
    let report_msg = {'msg_type': 'rbql_report'};
    if (error_type)
        report_msg["error_type"] = error_type;
    if (error_msg)
        report_msg["error_msg"] = error_msg;
    _unit_test_last_rbql_report = report_msg;
    await webview.postMessage(report_msg);
}


async function handle_rbql_client_message(webview, message, integration_test_options=null) {
    let message_type = message['msg_type'];

    if (message_type == 'handshake') {
        var backend_language = get_from_global_state('rbql_backend_language', 'js');
        var init_msg = {'msg_type': 'handshake', 'backend_language': backend_language};
        sample_preview_records_from_context(rbql_context, init_msg, preview_window_size);
        let path_key = file_path_to_query_key(rbql_context.input_document_path);
        if (last_rbql_queries.has(path_key))
            init_msg['last_query'] = last_rbql_queries.get(path_key);
        let history_list = get_from_global_state('rbql_query_history', []);
        init_msg['query_history'] = history_list;
        if (integration_test_options) {
            init_msg['integration_test_language'] = integration_test_options.rbql_backend;
            init_msg['integration_test_query'] = integration_test_options.rbql_query;
            init_msg['integration_test_with_headers'] = integration_test_options.with_headers || false;
            init_msg['integration_test_delay'] = integration_test_options.integration_test_delay || 2000;
        }
        await webview.postMessage(init_msg);
    }

    if (message_type == 'update_query') {
        let rbql_query = message['query'];
        if (!rbql_query)
            return;
        if (rbql_context.input_document_path)
            last_rbql_queries.set(file_path_to_query_key(rbql_context.input_document_path), rbql_query);
    }

    if (message_type == 'navigate') {
        var navig_direction = message['direction'];
        if (navig_direction == 'backward') {
            rbql_context.requested_start_record -= preview_window_size;
        } else if (navig_direction == 'forward') {
            rbql_context.requested_start_record += preview_window_size;
        } else if (navig_direction == 'begin') {
            rbql_context.requested_start_record = 0;
        } else if (navig_direction == 'end') {
            rbql_context.requested_start_record = rbql_context.input_document.lineCount; // This is just max possible value which is incorrect and will be adjusted later.
        }
        let protocol_message = {'msg_type': 'navigate'};
        sample_preview_records_from_context(rbql_context, protocol_message, preview_window_size);
        await webview.postMessage(protocol_message);
    }

    if (message_type == 'run') {
        let rbql_query = message['query'];
        let backend_language = message['backend_language'];
        let unwrap_input = message['unwrap_input'];
        let wrap_output = message['wrap_output'];
        let pretty_print = message['pretty_print'];
        let nested_table_path_parts = rbql_context.nested_table_path_parts !== undefined ? rbql_context.nested_table_path_parts : null;
        await update_query_history(rbql_query);
        await run_rbql_query(webview, rbql_context.input_document_path, backend_language, rbql_query, unwrap_input, wrap_output, pretty_print, nested_table_path_parts, integration_test_options);
    }

    if (message_type == 'edit_udf') {
        if (is_web_ext) {
            await send_report_to_webview(webview, 'Input error', 'UDFs are currently not supported in web version');
            return;
        }
        let backend_language = message['backend_language'];
        let udf_file_path = null;
        let default_content = '';
        if (backend_language == 'js') {
            udf_file_path = path.join(os.homedir(), '.rbql_init_source.js');
            default_content = rainbow_utils.get_default_js_udf_content();
        } else {
            udf_file_path = path.join(os.homedir(), '.rbql_init_source.py');
            default_content = rainbow_utils.get_default_python_udf_content();
        }
        if (!fs.existsSync(udf_file_path)) {
            fs.writeFileSync(udf_file_path, default_content);
        }
        let udf_doc = await vscode.workspace.openTextDocument(udf_file_path);
        await vscode.window.showTextDocument(udf_doc);
    }

    if (message_type == 'global_param_change') {
        await save_to_global_state(message['key'], message['value']);
    }
}


async function edit_rbql(integration_test_options=null) {
    let active_window = vscode.window;
    if (!active_window)
        return;
    let active_editor = active_window.activeTextEditor;
    if (!active_editor)
        return;
    let active_doc = active_editor.document;
    if (!active_doc)
        return;
    let orig_uri = active_doc.uri;
    if (!orig_uri)
        return;
    // For web orig_uri.scheme can have other valid values e.g. `vscode-test-web` when testing the browser integration.
    if (orig_uri.scheme != 'file' && orig_uri.scheme != 'untitled')
        return;
    let input_path = active_doc.fileName;
    if (!input_path) {
        show_single_line_error("Unable to run RBQL for this file");
        return;
    }

    rbql_context = {
        "input_document": active_doc,
        "input_document_path": input_path,
        "requested_start_record": 0
    };

    let rbql_preview_panel = vscode.window.createWebviewPanel('rbql-console', 'RBQL Console', vscode.ViewColumn.Active, {enableScripts: true});
    if (!client_html_template) {
        client_html_template = await load_resource_file_universal('rbql_client.html');
    }
    rbql_preview_panel.webview.html = adjust_webview_paths(rbql_preview_panel, client_html_template, ['rbql_client.js']);
    // A minor optimization here could be to pre-parse the records by calling the cache so we don't wait for them during the handshake, but it doesn't worth it.
    rbql_preview_panel.webview.onDidReceiveMessage(function(message) { handle_rbql_client_message(rbql_preview_panel.webview, message, integration_test_options); });
}

function is_eligible_scheme(vscode_doc)  {
    // Make sure that the the doc has a valid scheme.
    // We don't want to handle virtual docs and docs created by other extensions, see https://code.visualstudio.com/api/extension-guides/virtual-documents#events-and-visibility and https://github.com/mechatroner/vscode_rainbow_csv/issues/123
    // VScode also opens pairing virtual `.git` documents for git-controlled files that we also want to skip, see https://github.com/microsoft/vscode/issues/22561.
    // "vscode-test-web" scheme is used for browser unit tests.
    return vscode_doc && vscode_doc.uri && ['file', 'untitled', 'vscode-test-web'].indexOf(vscode_doc.uri.scheme) != -1;
}


function is_eligible_doc(vscode_doc) {
    // For new untitled scratch documents `fileName` would be "Untitled-1", "Untitled-2", etc, so we won't enter this branch.
    return vscode_doc && vscode_doc.uri && vscode_doc.fileName && is_eligible_scheme(vscode_doc);
}


function is_json_container(val) {
    return val !== null && val === Object(val);
}


function is_string_path_part(part) {
    return typeof part === 'string';
}


function autodetect_dataset(doc_text, min_dataset_size, min_keys_count=2) {
    let single_object_root = null;
    let single_object = true;
    try {
        single_object_root = JSON.parse(doc_text);
    } catch (e) {
        single_object = false;
    }
    if (single_object) {
        if (!is_json_container(single_object_root)) {
            return [/*is_single_object=*/true, null, null, /*is_json=*/false];
        }
        let dataset_path = autodetect_json_dataset.autodetect_dataset(single_object_root, min_dataset_size, min_keys_count);
        if (dataset_path === null) {
            return [/*is_single_object=*/true, null, null, /*is_json=*/true];
        }
        let dataset_records = single_object_root;
        for (let part of dataset_path) {
            dataset_records = dataset_records[part];
        }
        assert(Array.isArray(dataset_records));
        return [/*is_single_object=*/true, dataset_path, dataset_records, /*is_json=*/true];
    }
    let records = parse_json_string_as_stream(doc_text);
    let is_json = records.some(is_json_container);
    let dataset_path = autodetect_json_dataset.autodetect_dataset(records, min_dataset_size, min_keys_count);
    if (dataset_path === null) {
        return [/*is_single_object=*/false, null, null, is_json];
    }
    return [/*is_single_object=*/false, null, records, /*is_json=*/true];
}


function build_reversed_quoted_key_path(dataset_path, key_path) {
    let dataset_key_parts = dataset_path ? dataset_path.filter(is_string_path_part) : [];
    let full_path = dataset_key_parts.concat(key_path);
    let quoted_path = [];
    for (let part of full_path) {
        quoted_path.push(JSON.stringify(part));
    }
    return quoted_path.reverse();
}


function build_document_model_for_doc(document, log_wrapper) {
    try {
        let [lines, line_nums] = parse_document_range(vscode, document, new vscode.Range(0, 0, document.lineCount, 0));
        let model = document_model.build_document_model(lines, line_nums, document.version);
        log_wrapper.log_doc_event(`document model built: version=${model.document_version}, is_single_root=${model.is_single_root}, root_count=${model.root_count}, reverse_events=${model.reverse_events.length}`, document);
        return model;
    } catch (e) {
        log_wrapper.log_doc_event(`failed to build document model: ${e}`, document);
        return null;
    }
}


function autodetect_and_cache_highlight_keys(document, logging_context_id=null) {
    let log_wrapper = new StackContextLogWrapper('autodetecting highlight keys', logging_context_id);
    if (!is_eligible_doc(document)) {
        log_wrapper.log_simple_event('abort: ineligible doc');
        return;
    }
    if (!is_supported_language(document.languageId)) {
        log_wrapper.log_simple_event(`abort: ineligible language id: ${document.languageId}`);
        return;
    }

    let config = vscode.workspace.getConfiguration('rainbow-json');
    let min_frequency = config.get('autohighlight_key_frequency', 2);
    let min_keys_count = config.get('autohighlight_min_keys_count', 2);
    let max_keys_count = config.get('autohighlight_max_keys_count', 5);
    max_keys_count = Math.min(max_keys_count, rainbow_token_types.length);
    let min_dataset_size = min_frequency;

    let doc_text = document.getText();
    let is_single_object = false;
    let dataset_path = null;
    let dataset_records = null;
    let is_json = false;
    try {
        [is_single_object, dataset_path, dataset_records, is_json] = autodetect_dataset(doc_text, min_dataset_size, min_keys_count);
    } catch (e) {
        log_wrapper.log_doc_event(`abort: failed to parse document: ${e}`, document);
        per_doc_dataset.set(document.fileName, { is_json: false, has_dataset: false, dataset_path: null, keys_to_highlight: [], document_model: null });
        return;
    }

    let doc_model = is_json ? build_document_model_for_doc(document, log_wrapper) : null;

    if (!dataset_records) {
        log_wrapper.log_doc_event(`no json dataset detected (is_json=${is_json})`, document);
        per_doc_dataset.set(document.fileName, { is_json: is_json, has_dataset: false, dataset_path: null, keys_to_highlight: [], document_model: doc_model });
        return;
    }

    log_wrapper.log_doc_event(`dataset detected: is_single_object=${is_single_object}, dataset_path=${JSON.stringify(dataset_path)}, num_records=${dataset_records.length}`, document);
    let top_key_paths = autodetect_json_dataset.get_top_keys_to_highlight(dataset_records, min_frequency, min_keys_count, max_keys_count);
    log_wrapper.log_doc_event(`number of frequent keys found in dataset: ${top_key_paths.length}`, document);

    let keys_to_highlight = top_key_paths.map(build_reversed_quoted_key_path.bind(null, dataset_path));
    per_doc_dataset.set(document.fileName, { is_json: true, has_dataset: true, dataset_path: dataset_path, keys_to_highlight: keys_to_highlight, document_model: doc_model });
}


function use_as_dataset_root() {
    let log_wrapper = new StackContextLogWrapper('use as dataset root');
    let editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showErrorMessage('No active editor');
        return;
    }
    let document = editor.document;
    if (!is_eligible_doc(document) || !is_supported_language(document.languageId)) {
        vscode.window.showErrorMessage('Not a JSON file');
        return;
    }

    let root_object = null;
    try {
        root_object = JSON.parse(document.getText());
    } catch (e) {
        vscode.window.showErrorMessage('Use as Dataset Root is only supported for single-object JSON files');
        return;
    }
    if (!is_json_container(root_object)) {
        vscode.window.showErrorMessage('Use as Dataset Root is only supported for single-object JSON files');
        return;
    }

    let [lines, line_nums] = parse_document_range(vscode, document, new vscode.Range(0, 0, document.lineCount, 0));
    let full_objects = null;
    try {
        full_objects = json_parse.parse_json_objects(lines, line_nums);
    } catch (e) {
        vscode.window.showErrorMessage(`Failed to parse JSON document: ${e.message}`);
        return;
    }
    if (!full_objects || full_objects.length !== 1) {
        vscode.window.showErrorMessage('Use as Dataset Root is only supported for single-object JSON files');
        return;
    }

    let target_path = rainbow_utils.find_container_path_at_position(full_objects[0], editor.selection.active);
    if (target_path === null) {
        vscode.window.showErrorMessage('Place cursor on a JSON array or object to use as dataset root');
        return;
    }

    let target_container = null;
    try {
        target_container = rainbow_utils.descend_into_nested_container(root_object, target_path);
    } catch (e) {
        vscode.window.showErrorMessage(e.message);
        return;
    }

    let keys_to_highlight = [];
    if (Array.isArray(target_container)) {
        let config = vscode.workspace.getConfiguration('rainbow-json');
        let min_frequency = config.get('autohighlight_key_frequency', 2);
        let min_keys_count = config.get('autohighlight_min_keys_count', 2);
        let max_keys_count = config.get('autohighlight_max_keys_count', 5);
        max_keys_count = Math.min(max_keys_count, rainbow_token_types.length);
        let top_key_paths = autodetect_json_dataset.get_top_keys_to_highlight(target_container, min_frequency, min_keys_count, max_keys_count);
        keys_to_highlight = top_key_paths.map(build_reversed_quoted_key_path.bind(null, target_path));
    }

    log_wrapper.log_doc_event(`dataset root selected: path=${JSON.stringify(target_path)}, keys=${keys_to_highlight.length}`, document);
    let existing_dataset = per_doc_dataset.get(document.fileName);
    let existing_model = existing_dataset ? existing_dataset.document_model : null;
    per_doc_dataset.set(document.fileName, { is_json: true, has_dataset: true, dataset_path: target_path, keys_to_highlight: keys_to_highlight, document_model: existing_model });
    disabled_docs.delete(document.fileName);
    reregister_semantic_token_provider();
    update_active_doc_ui(document, log_wrapper.context_id);
}


function handle_editor_switch(editor) {
    let log_wrapper = new StackContextLogWrapper('handle_editor_switch');
    // This event is not triggered when language mode is changed.
    // We need this handler to hide and show UI elements when user switches between the doc tabs.
    // When the file is larger than 50MB, editor and active_doc are null/undefined.
    let active_doc = editor ? editor.document : null;
    log_wrapper.log_doc_event('editor switch', active_doc);
    update_active_doc_ui(active_doc, log_wrapper.context_id);
}


async function handle_doc_open(vscode_doc) {
    let log_wrapper = new StackContextLogWrapper('handle_doc_open');
    log_wrapper.log_doc_event('opening doc', vscode_doc);

    if (!is_eligible_doc(vscode_doc)) {
        log_wrapper.log_simple_event('abort: ineligible doc');
        return;
    }

    // VSCode supports jsonl and displays it as "JSON Lines". It also apparently supports "jsonc" - json with comments.
    // Note: jsonl apparently works fine with json streams i.e. with objects spanning multiple lines i.e. pretty-printed json lines.
    // TODO support jsonc somehow.
    if (!is_supported_language(vscode_doc.languageId)) {
        log_wrapper.log_simple_event(`abort: ineligible language id: ${vscode_doc.languageId}`);
        if (is_active_doc(vscode_doc)) {
            hide_rbql_status_bar_button();
            set_is_json_context(false);
        }
        return;
    }

    // We won't change the filetype for plaintext because keeping it plaintext avoids interfering with rainbow highlighting.
    if (!per_doc_dataset.has(vscode_doc.fileName)) {
        autodetect_and_cache_highlight_keys(vscode_doc, log_wrapper.context_id);
    }

    if (is_active_doc(vscode_doc)) {
        update_active_doc_ui(vscode_doc, log_wrapper.context_id);
    }

    log_wrapper.log_simple_event('finishing');
}


function clear_pending_doc_model_updates() {
    for (let timer_id of pending_doc_model_updates.values()) {
        clearTimeout(timer_id);
    }
    pending_doc_model_updates.clear();
}


function rebuild_doc_model_on_debounce(document) {
    let file_name = document.fileName;
    pending_doc_model_updates.delete(file_name);
    if (document.isClosed) {
        return;
    }
    let current_dataset = per_doc_dataset.get(file_name);
    if (!current_dataset || !current_dataset.is_json) {
        return;
    }
    let log_wrapper = new StackContextLogWrapper('update document model');
    current_dataset.document_model = build_document_model_for_doc(document, log_wrapper);
    if (current_dataset.document_model !== null && active_token_provider !== null) {
        active_token_provider.refresh();
    }
}


function handle_doc_change(event) {
    let document = event.document;
    // VS Code fires onDidChangeTextDocument for metadata/dirty-state changes with empty contentChanges.
    if (!event.contentChanges || !event.contentChanges.length) {
        return;
    }
    if (!is_eligible_doc(document) || !is_supported_language(document.languageId)) {
        return;
    }
    let file_name = document.fileName;
    let doc_dataset = per_doc_dataset.get(file_name);
    if (!doc_dataset || !doc_dataset.is_json) {
        return;
    }
    // Drop the stale model immediately so edits before the debounce fires cannot match shifted positions.
    doc_dataset.document_model = null;
    let existing_timer = pending_doc_model_updates.get(file_name);
    if (existing_timer !== undefined) {
        clearTimeout(existing_timer);
    }
    let debounce_ms = document.lineCount >= large_doc_line_count_threshold ? large_doc_model_update_debounce_ms : small_doc_model_update_debounce_ms;
    let timer_id = setTimeout(rebuild_doc_model_on_debounce, debounce_ms, document);
    pending_doc_model_updates.set(file_name, timer_id);
}


function update_extension_config() {
    let config = vscode.workspace.getConfiguration('rainbow-json');
    let logging_enabled_before = extension_context.logging_enabled;
    extension_context.logging_enabled = config.get('enable_debug_logging', false);
    if (extension_context.logging_enabled && !logging_enabled_before) {
        let log_wrapper = new StackContextLogWrapper('config change');
        log_wrapper.log_simple_event('logging enabled');
    }
}


async function activate(context) {
    web_extension_uri = context.extensionUri;
    global_state = context.globalState;
    if (!is_web_ext && context.asAbsolutePath) {
        vscode_rbql_script_path = context.asAbsolutePath('rbql_core/vscode_rbql.py');
    }

    try {
        debug_log_output_channel = vscode.window.createOutputChannel('rainbow_json_debug_channel', {log: true});
    } catch (_error) {
        console.error('Rainbow JSON: Failed to create output log channel');
    }

    update_extension_config();

    reregister_semantic_token_provider();
    let enable_disposable = vscode.commands.registerCommand('rainbow-json.Enable', () => {
        enable_highlighting_for_active_doc();
    });
    let disable_disposable = vscode.commands.registerCommand('rainbow-json.Disable', () => {
        disable_highlighting_for_active_doc();
    });
    let rbql_cmd = vscode.commands.registerCommand('rainbow-json.RBQL', edit_rbql);
    let use_as_dataset_root_disposable = vscode.commands.registerCommand('rainbow-json.UseAsDatasetRoot', use_as_dataset_root);
    let toggle_key_disposable = vscode.commands.registerCommand('rainbow-json.ToggleKeyHighlight', () => {
        let log_wrapper = new StackContextLogWrapper('toggle key highlight');
        let editor = vscode.window.activeTextEditor;
        if (!editor) {
            vscode.window.showErrorMessage('No active editor');
            return;
        }
        let document = editor.document;
        if (!is_supported_language(document.languageId)) {
            vscode.window.showErrorMessage('Not a JSON file');
            return;
        }
        let position = editor.selection.active;
        let key_path = get_key_path_at_cursor(document, position);
        log_wrapper.log_simple_event(`toggling highlight for key path ${key_path}`);
        if (!key_path || key_path.length === 0) {
            vscode.window.showErrorMessage('No JSON key found at cursor position');
            return;
        }
        toggle_key_highlight(document, key_path);
    });

    let doc_open_event = vscode.workspace.onDidOpenTextDocument(handle_doc_open);
    let doc_change_event = vscode.workspace.onDidChangeTextDocument(handle_doc_change);
    let switch_event = vscode.window.onDidChangeActiveTextEditor(handle_editor_switch);
    let config_change_event = vscode.workspace.onDidChangeConfiguration(update_extension_config);

    context.subscriptions.push(enable_disposable);
    context.subscriptions.push(disable_disposable);
    context.subscriptions.push(toggle_key_disposable);
    context.subscriptions.push(use_as_dataset_root_disposable);
    context.subscriptions.push(rbql_cmd);
    context.subscriptions.push(doc_open_event);
    context.subscriptions.push(doc_change_event);
    context.subscriptions.push(switch_event);
    context.subscriptions.push(config_change_event);

    // Need this because "onDidOpenTextDocument()" doesn't get called for the first open document.
    let active_doc = get_active_doc();
    if (active_doc) {
        handle_doc_open(active_doc);
    }
}

function deactivate() {
    clear_pending_doc_model_updates();
    disable_dynamic_semantic_tokenization();
    if (rbql_status_bar_button) {
        rbql_status_bar_button.dispose();
        rbql_status_bar_button = null;
    }
}

// eslint-disable-next-line no-undef
module.exports = {
    activate,
    deactivate
};
