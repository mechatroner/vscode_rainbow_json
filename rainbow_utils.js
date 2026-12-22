function get_path_signature(path) {
    // Here we could have used JSON.stringify() instead of path.join('->'), but the later is probably faster and should also be reliable enough.
    return path ? path.join('->') : null;
}

function get_default_js_udf_content() {
    let default_content = `// This file can be used to store RBQL UDFs. Example:
    //
    // function foo(value) {
    //     return 'foo ' + String(value.length);
    // }
    //
    // Functions defined in this file can be used in RBQL queries e.g.
    // SELECT foo(a1), a2 WHERE foo(a3) != 'foo 5' LIMIT 10
    //
    // Don't forget to save this file after editing!
    //
    // Write your own functions below this line:
    `.replace(new RegExp(/^  */, 'mg'), '');
    return default_content;
}


function get_default_python_udf_content() {
    let default_content = `# This file can be used to store RBQL UDFs. Example:
    #
    # def foo(value):
    #     return 'foo ' + str(len(value))
    #
    #
    # Functions defined in this file can be used in RBQL queries e.g.
    # SELECT foo(a1), a2 WHERE foo(a3) != 'foo 5' LIMIT 10
    #
    # Don't forget to save this file after editing!
    #
    # Write your own functions below this line:
    `.replace(new RegExp(/^  */, 'mg'), '');
    return default_content;
}

// TODO consider adjusting UI to use an interactive element for path selection instead of a textbox entry so that we can get rid of parse_nested_path_string_for_rbql_preview_ui and format_nested_path_for_rbql_preview_ui.
function parse_nested_path_string_for_rbql_preview_ui(nested_path_string) {
    if (nested_path_string === null || nested_path_string === undefined) {
        return [];
    }
    let trimmed = String(nested_path_string).trim();
    if (!trimmed || trimmed === '.') {
        return [];
    }
    if (trimmed.startsWith('[')) {
        try {
            let parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                for (let part of parsed) {
                    if (typeof part !== 'string' && !Number.isInteger(part)) {
                        throw new Error(`Invalid path element in JSON array: ${JSON.stringify(part)}`);
                    }
                }
                return parsed;
            }
        } catch (e) {
            if (e instanceof SyntaxError) {
                // Could be bracket notation like "[0].items", fall through to dot/bracket parser.
            } else {
                throw e;
            }
        }
    }
    let normalized = trimmed.replace(/^\.+|\.+$/g, '');
    if (!normalized) {
        return [];
    }
    // Insert dots around bracket subscripts so both "a[0].b" and "a.[0].b" work uniformly.
    let expanded = normalized.replace(/\[/g, '.[').replace(/\]/g, '].');
    let raw_parts = expanded.split('.');
    let result = [];
    for (let part of raw_parts) {
        part = part.trim();
        if (!part.length) {
            continue;
        }
        if (part.startsWith('[')) {
            if (!part.endsWith(']')) {
                throw new Error(`Bad integer subscript format in "${nested_path_string}"`);
            }
            let idx_str = part.slice(1, -1).trim();
            if (!/^-?\d+$/.test(idx_str)) {
                throw new Error(`Non-integer in subscript "${part}"`);
            }
            result.push(parseInt(idx_str, 10));
        } else if (part.indexOf(']') !== -1) {
            throw new Error(`Unexpected "]" in path "${nested_path_string}"`);
        } else {
            result.push(part);
        }
    }
    return result;
}


function format_nested_path_for_rbql_preview_ui(path_parts) {
    if (!path_parts || !path_parts.length) {
        return '';
    }
    let simple = true;
    for (let part of path_parts) {
        if (typeof part === 'number') {
            if (!Number.isInteger(part)) {
                simple = false;
                break;
            }
        } else if (typeof part === 'string') {
            if (!part.length || /[.\[\]\s]/.test(part)) {
                simple = false;
                break;
            }
        } else {
            simple = false;
            break;
        }
    }
    if (!simple) {
        return JSON.stringify(path_parts);
    }
    let formatted = '';
    for (let part of path_parts) {
        if (typeof part === 'number') {
            formatted += `[${part}]`;
        } else {
            formatted += (formatted.length ? '.' : '') + part;
        }
    }
    return formatted;
}


function descend_into_nested_container(root_object, nested_table_path_parts) {
    let current = root_object;
    let current_path_descriptor = '.';
    if (nested_table_path_parts) {
        for (let part of nested_table_path_parts) {
            if (current === null || current !== Object(current)) {
                throw new Error(`Unable to descend into "${part}" node from ${current_path_descriptor} node`);
            }
            current = current[part];
            if (current === null || current !== Object(current)) {
                throw new Error(`Unable to descend into "${part}" node from ${current_path_descriptor} node`);
            }
            current_path_descriptor += `${part}.`;
        }
    }
    if (current === null || current !== Object(current)) {
        throw new Error(`Target JSON node at ${current_path_descriptor} is a primitive value and cannot be iterated`);
    }
    return current;
}


// FIXME Check if this duplicates other existing code.
function position_in_range(position, start_pos, end_pos) {
    if (!start_pos || !end_pos) {
        return false;
    }
    if (position.line < start_pos.line || position.line > end_pos.line) {
        return false;
    }
    if (position.line === start_pos.line && position.character < start_pos.character) {
        return false;
    }
    if (position.line === end_pos.line && position.character > end_pos.character) {
        return false;
    }
    return true;
}


// FIXME Check if this duplicates other existing code.
// Recursive helper for find_container_path_at_position; returns { path } when position is inside node (with path=null on scalars) or null if outside.
function find_container_path_at_position_recursive(node, position, current_path) {
    let full_start = node.parent_key_position !== null ? node.parent_key_position : node.start_position;
    if (!position_in_range(position, full_start, node.end_position)) {
        return null;
    }
    if (node.node_type === 'SCALAR') {
        return { path: null };
    }
    let next_path = current_path.slice();
    if (node.parent_key !== null) {
        next_path.push(JSON.parse(node.parent_key));
    } else if (node.parent_array_index !== null) {
        next_path.push(node.parent_array_index);
    }
    for (let child of node.children) {
        let child_result = find_container_path_at_position_recursive(child, position, next_path);
        if (child_result !== null) {
            return child_result;
        }
    }
    return { path: next_path };
}


// Finds the unquoted key/index path to the innermost JSON array or object at position, or null if on a scalar or outside node.
function find_container_path_at_position(node, position) {
    let result = find_container_path_at_position_recursive(node, position, []);
    return result ? result.path : null;
}


module.exports = {
    get_default_js_udf_content,
    get_default_python_udf_content,
    get_path_signature,
    parse_nested_path_string_for_rbql_preview_ui,
    format_nested_path_for_rbql_preview_ui,
    descend_into_nested_container,
    find_container_path_at_position
};
