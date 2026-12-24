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
    // SELECT foo(a.bar), a.baz WHERE foo(a.qux) != 'foo 5' LIMIT 10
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
    # SELECT foo(a.bar), a.baz WHERE foo(a.qux) != 'foo 5' LIMIT 10
    #
    # Don't forget to save this file after editing!
    #
    # Write your own functions below this line:
    `.replace(new RegExp(/^  */, 'mg'), '');
    return default_content;
}


// TODO consider simplifying this.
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


// Recursive helper for find_container_path_at_position; returns { path } when position is inside node (with path=null on scalars) or null if outside.
function find_container_path_at_position_recursive(node, position, current_path) {
    let full_range = node.getFullRange();
    if (!full_range || !full_range.contains(position)) {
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


// Descends a parsed RainbowJsonNode tree along unquoted string keys and integer array indices, returning the target node or null.
function find_node_by_path(root_node, path_parts) {
    let current = root_node;
    if (!current || !path_parts) {
        return null;
    }
    for (let part of path_parts) {
        let next = null;
        if (typeof part === 'string') {
            for (let child of current.children) {
                if (child.parent_key !== null && JSON.parse(child.parent_key) === part) {
                    next = child;
                    break;
                }
            }
        } else if (typeof part === 'number') {
            for (let child of current.children) {
                if (child.parent_array_index === part) {
                    next = child;
                    break;
                }
            }
        }
        if (!next) {
            return null;
        }
        current = next;
    }
    return current;
}


module.exports = {
    get_default_js_udf_content,
    get_default_python_udf_content,
    get_path_signature,
    format_nested_path_for_rbql_preview_ui,
    descend_into_nested_container,
    find_container_path_at_position,
    find_node_by_path
};
