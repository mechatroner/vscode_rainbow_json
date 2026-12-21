var rbql_running = false;

var handshake_completed = false;

var query_history = [];

const vscode = acquireVsCodeApi();

var global_css_style = null;

var last_preview_message = null;

var adjust_join_table_header_callback = null;

var unwrap_input = false; // TODO make this flag a UI checkbox that re-draws preview on click
var is_single_object = false;

function report_backend_language_change() {
    let backend_language = document.getElementById('select_backend_language').value;
    vscode.postMessage({'msg_type': 'global_param_change', 'key': 'rbql_backend_language', 'value': backend_language});
    assign_backend_lang_selection_title();
}


function remove_children(root_node) {
    while (root_node.firstChild) {
        root_node.removeChild(root_node.firstChild);
    }
}


function add_header_cell_with_text(cell_text, dst_row_elem) {
    let cell = document.createElement('th');
    cell.textContent = cell_text;
    dst_row_elem.appendChild(cell);
}


function add_header_row(table, is_kv) {
    let row_elem = document.createElement('tr');
    add_header_cell_with_text('NR', row_elem);
    if (is_kv) {
        add_header_cell_with_text('a.key', row_elem);
        add_header_cell_with_text('a.val', row_elem);
    } else {
        add_header_cell_with_text('a', row_elem);
    }
    table.appendChild(row_elem);
}


function format_row_pretty(expand_button, row_div, json_obj) {
    remove_children(row_div)
    expand_button.textContent = '\u25B2'; // Up Triangle char
    row_div.className = 'json_container_expanded';
    row_div.textContent = JSON.stringify(json_obj, null, 4); 
}

function format_row_inline(expand_button, row_div, json_obj) {
    remove_children(row_div)
    expand_button.textContent = '\u25BC'; // Down Triangle char
    row_div.className = 'json_container_inline';
    let max_length = 1000;
    let add_ellipsis = false;
    let cell_text = JSON.stringify(json_obj);
    if (cell_text.length > max_length) {
        cell_text = cell_text.substr(0, max_length);
        add_ellipsis = true;
    }
    let span = document.createElement('span');
    span.textContent = cell_text;
    row_div.appendChild(span);
    if (add_ellipsis) {
        let ellipsis_span = document.createElement('span');
        ellipsis_span.style.color = global_css_style.getPropertyValue('--vscode-editorWarning-foreground');
        ellipsis_span.textContent = ' ...';
        ellipsis_span.title = 'value too long to display';
        row_div.appendChild(ellipsis_span);
    }
}

function toggle_row_pretty_inline(expand_button, row_div, json_obj) {
    if (expand_button.textContent == '\u25BC' /* Down triangle */) {
        format_row_pretty(expand_button, row_div, json_obj);
    } else {
        format_row_inline(expand_button, row_div, json_obj);
    }
}

function make_data_cell(json_obj) {
    let cell = document.createElement('td');
    let expand_button = document.createElement('button');
    expand_button.className = 'expand_button';
    cell.appendChild(expand_button);
    let entry_div = document.createElement('div');
    cell.appendChild(entry_div);
    format_row_inline(expand_button, entry_div, json_obj);
    expand_button.addEventListener("click", () => { toggle_row_pretty_inline(expand_button, entry_div, json_obj); });
    return cell;
}


function make_nr_cell(cell_text) {
    let nr_cell = document.createElement('td');
    nr_cell.textContent = cell_text;
    return nr_cell;
}


function make_preview_table() {
    if (!last_preview_message)
        return;
    let records = last_preview_message.preview_records;
    let actual_start_record = last_preview_message.actual_start_record;
    let preview_error = last_preview_message.preview_sampling_error;

    var table = document.getElementById('preview_table');
    remove_children(table);
    if (preview_error) {
        let row = document.createElement('tr');
        table.appendChild(row);
        let span = document.createElement('span');
        span.style.color = global_css_style.getPropertyValue('--vscode-inputValidation-errorForeground');
        span.textContent = 'Unable to display preview table and run RBQL query:';
        row.appendChild(span);
        row.appendChild(document.createElement('br'));
        span = document.createElement('span');
        span.style.color = global_css_style.getPropertyValue('--vscode-inputValidation-errorForeground');
        span.textContent = preview_error;
        row.appendChild(span);
        return;
    }

    let is_kv = last_preview_message.is_kv;
    add_header_row(table, is_kv);
    for (var r = 0; r < records.length; r++) {
        let row = document.createElement('tr');
        let NR = r + actual_start_record + 1;
        row.appendChild(make_nr_cell(String(NR)));
        if (is_kv) {
            row.appendChild(make_nr_cell(String(records[r][0])));
            row.appendChild(make_data_cell(records[r][1]));
        } else {
            row.appendChild(make_data_cell(records[r]));
        }
        table.appendChild(row);
    }
}


function navigate_preview(direction) {
    vscode.postMessage({'msg_type': 'navigate', 'direction': direction});
}


function preview_backward() {
    navigate_preview('backward');
}


function preview_forward() {
    navigate_preview('forward');
}


function preview_begin() {
    navigate_preview('begin');
}


function preview_end() {
    navigate_preview('end');
}


function show_error(error_type, error_msg) {
    error_msg = error_msg.replace('\r?\n', '\r\n');
    document.getElementById('error_message_header').textContent = 'Error type: "' + error_type + '"';
    document.getElementById('error_message_details').textContent = error_msg;
    document.getElementById('rbql_error_message').style.display = 'block';
    document.getElementById('ack_error').focus();
}


function hide_error_msg() {
    document.getElementById('rbql_error_message').style.display = 'none';
    document.getElementById("rbql_input").focus();
}



function register_history_callback(button_element, query) {
    button_element.addEventListener("click", () => { document.getElementById('rbql_input').value = query; });
}


function toggle_history() {
    let query_history_block = document.getElementById('query_history');
    var style_before = query_history_block.style.display;
    var new_style = style_before == 'block' ? 'none' : 'block';
    if (new_style == 'block') {
        document.getElementById('toggle_history_btn').textContent = '\u25BC';
    } else {
        document.getElementById('toggle_history_btn').textContent = '\u25B2';
    }
    let history_entries_block = document.getElementById('history_entries');
    remove_children(history_entries_block);
    for (let nr = 0; nr < query_history.length; nr++) {
        let entry_button = document.createElement('button');
        entry_button.className = 'history_button';
        entry_button.textContent = query_history[nr];
        register_history_callback(entry_button, query_history[nr]);
        history_entries_block.appendChild(entry_button);
    }
    query_history_block.style.display = new_style;
    let calculated_height = query_history_block.offsetHeight;
    let text_input_coordinates = document.getElementById('rbql_input').getBoundingClientRect();
    query_history_block.style.left = text_input_coordinates.left + 'px';
    query_history_block.style.top = (text_input_coordinates.top - calculated_height) + 'px';
}


function clear_history() {
    query_history = [];
    toggle_history();
    vscode.postMessage({'msg_type': 'global_param_change', 'key': 'rbql_query_history', 'value': []});
}


function apply_nested_path() {
    let nested_path_str = document.getElementById('nested_path_input').value;
    vscode.postMessage({'msg_type': 'new_nested_path', 'nested_path_str': nested_path_str});
}


function handle_nested_path_keydown(event) {
    if (event.keyCode == 13) {
        apply_nested_path();
    }
}


function start_rbql() {
    var rbql_text = document.getElementById('rbql_input').value;
    if (!rbql_text || rbql_running)
        return;
    rbql_running = true;
    document.getElementById('rbql_run_btn').textContent = "\u231B";
    let backend_language = document.getElementById('select_backend_language').value;
    let pretty_print = document.getElementById('pretty_print').checked;
    let wrap_output = document.getElementById('wrap_output').checked;
    let run_msg = {'msg_type': 'run', 'query': rbql_text, 'backend_language': backend_language, 'unwrap_input': unwrap_input, 'wrap_output': wrap_output, 'pretty_print': pretty_print};
    if (is_single_object) {
        run_msg['nested_path_str'] = document.getElementById('nested_path_input').value;
    }
    vscode.postMessage(run_msg);
}


function handle_message(msg_event) {
    var message = msg_event.data;
    console.log('message received at client: ' + JSON.stringify(msg_event));
    let message_type = message['msg_type'];

    if (message_type == 'handshake') {
        if (handshake_completed)
            return;
        handshake_completed = true;
        if (message.hasOwnProperty('last_query')) {
            document.getElementById('rbql_input').value = message['last_query'];
        }
        if (message.hasOwnProperty('query_history')) {
            query_history = message['query_history'];
        }
        let pretty_print = message['pretty_print']; // FIXME pass from global state preferences
        let is_array = message['is_array'];
        is_single_object = message['is_single_object'];
        last_preview_message = message;
        document.getElementById("select_backend_language").value = message['backend_language'];
        assign_backend_lang_selection_title();
        document.getElementById("pretty_print").checked = pretty_print;
        unwrap_input = is_array;
        document.getElementById("wrap_output").checked = is_array; // By default wrap output if we unwrap input (which we do for arrays).
        let nested_path_section = document.getElementById("nested_path_section");
        if (is_single_object) {
            nested_path_section.style.display = 'block';
            document.getElementById("nested_path_input").value = message['nested_table_path_str'] || '';
        } else {
            nested_path_section.style.display = 'none';
        }
        make_preview_table();

        let integration_test_query = message['integration_test_query'];
        let integration_test_language = message['integration_test_language'];
        let integration_test_delay = message.hasOwnProperty('integration_test_delay') ? message.integration_test_delay : 2000;
        if (integration_test_query && integration_test_language) {
            if (message['integration_test_pretty_print']) {
                document.getElementById("pretty_print").checked = true;
            } else {
                document.getElementById("pretty_print").checked = false;
            }
            document.getElementById("select_backend_language").value = integration_test_language;
            assign_backend_lang_selection_title();
            document.getElementById('rbql_input').value = integration_test_query;
            setTimeout(function() {
                start_rbql();
            }, integration_test_delay);
        }
    }

    if (message_type == 'navigate') {
        last_preview_message = message;
        make_preview_table();
    }

    if (message_type == 'new_nested_samples') {
        last_preview_message = message;
        if (!message.preview_sampling_error) {
            let is_array = message['is_array'];
            unwrap_input = is_array;
            document.getElementById("wrap_output").checked = is_array;
            if (message.hasOwnProperty('nested_table_path_str')) {
                document.getElementById("nested_path_input").value = message['nested_table_path_str'];
            }
        }
        make_preview_table();
    }

    if (message_type == 'rbql_report') {
        rbql_running = false;
        if (message.hasOwnProperty('error_type') || message.hasOwnProperty('error_msg')) {
            let error_type = message.hasOwnProperty('error_type') ? message['error_type'] : 'Unexpected';
            let error_msg = message.hasOwnProperty('error_msg') ? message['error_msg'] : 'Unknown Error';
            show_error(error_type, error_msg);
        }
        document.getElementById('rbql_run_btn').textContent = "Run";
    }
}


function is_printable_key_code(keycode) {
    // Taken from here: https://stackoverflow.com/a/12467610/2898283
    return (keycode > 47 && keycode < 58) || keycode == 32 || (keycode > 64 && keycode < 91) || (keycode > 185 && keycode < 193) || (keycode > 218 && keycode < 223);
}


function handle_input_keyup(event) {
    if (is_printable_key_code(event.keyCode) || event.keyCode == 8 /* Bakspace */) {
        let current_query = document.getElementById('rbql_input').value;
        vscode.postMessage({'msg_type': 'update_query', 'query': current_query});
    }
}


function handle_input_keydown(event) {
    if (event.keyCode == 13) {
        start_rbql();
    }
}


function assign_backend_lang_selection_title() {
    let select_backend_element = document.getElementById('select_backend_language');
    let backend_language = select_backend_element.value;
    if (backend_language == 'js') {
        select_backend_element.title = 'Allows to use JS expressions such as: `Math.sqrt(a1)`, `a2.substring(1, 5)`, `a3.toUpperCase()`, etc';
    } else {
        select_backend_element.title = 'Allows to use Python expressions such as: `math.sqrt(float(a1))`, `a2[1:5]`, `a3.upper()`, etc';
    }
}


function handle_udf_edit() {
    let backend_language = document.getElementById('select_backend_language').value;
    vscode.postMessage({'msg_type': 'edit_udf', 'backend_language': backend_language});
}


function main() {
    global_css_style = getComputedStyle(document.body);
    assign_backend_lang_selection_title();

    window.addEventListener('message', handle_message);
    vscode.postMessage({'msg_type': 'handshake'});

    document.getElementById("rbql_run_btn").addEventListener("click", start_rbql);
    document.getElementById("select_backend_language").addEventListener("change", report_backend_language_change);
    document.getElementById("ack_error").addEventListener("click", hide_error_msg);
    document.getElementById("toggle_history_btn").addEventListener("click", toggle_history);
    document.getElementById("clear_history_btn").addEventListener("click", clear_history);
    document.getElementById("go_begin").addEventListener("click", preview_begin);
    document.getElementById("go_backward").addEventListener("click", preview_backward);
    document.getElementById("go_forward").addEventListener("click", preview_forward);
    document.getElementById("go_end").addEventListener("click", preview_end);
    document.getElementById("rbql_input").addEventListener("keyup", handle_input_keyup);
    document.getElementById("rbql_input").addEventListener("keydown", handle_input_keydown);
    document.getElementById("udf_button").addEventListener("click", handle_udf_edit);
    document.getElementById("apply_nested_path_btn").addEventListener("click", apply_nested_path);
    document.getElementById("nested_path_input").addEventListener("keydown", handle_nested_path_keydown);
    document.getElementById("rbql_input").focus();
}


document.addEventListener("DOMContentLoaded", function(_event) {
    main();
});
