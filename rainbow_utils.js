const json_parse = require('./json_parse');

function get_path_signature(path) {
    return path ? path.join('->') : null;
}

/**
 * Recursively collects all (key, path) pairs from a node
 * @param {json_parse.RainbowJsonNode} node
 * @param {string[]} path - Current path like ["root", "foo", "bar"]
 * @param {Map<string, {count: number, order: number, name: string, path: string}>} freq_map
 */
function collect_keys_from_node(node, path, freq_map) {
    path = path.slice();
    if (node.parent_key) { // Array elements don't have parent keys.
        path.push(node.parent_key);
        let path_key = get_path_signature(path);
        if (freq_map.has(path_key)) {
            freq_map.get(path_key).count++;
        } else {
            let key_count = freq_map.size;
            freq_map.set(path_key, { count: 1, order: key_count, path: path.slice() });
        }
    }

    if (node.children) {
        for (let child of node.children) {
            collect_keys_from_node(child, path, freq_map);
        }
    }
}

// FIXME figure out if we still need this.
function calculate_key_frequency_stats(lines, line_nums) {
    let records = [];
    try {
        // TODO in stats calculation we can do less robust error handling than in incremental parsing to ensure that we can use 'root' as the first path element.
        records = json_parse.parse_json_objects(lines, line_nums);
    } catch (e) {
        return [];
    }

    // Collect all (key, path) pairs with frequency and first-seen order
    let freq_map = new Map();
    for (let record of records) {
        // TODO: consider using 'root' as the first element here after making parsing in frequency stats more strict.
        // Using `root` would also allow matching to incremental matches to be more strict if it also adds 'root' for fully parsed records without incomplete parents.
        collect_keys_from_node(record, [], freq_map);
    }

    // Convert to array and sort by frequency (desc), then by first-seen order (asc) for ties
    let sorted_pairs = Array.from(freq_map.values())
        .sort((a, b) => {
            if (b.count !== a.count) {
                return b.count - a.count;
            }
            return a.order - b.order;
        });

    // Return top N most frequent (key, path) pairs
    return sorted_pairs.slice().map(item => ({ path: item.path, count: item.count }));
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


module.exports = {
    get_default_js_udf_content,
    get_default_python_udf_content,
    get_path_signature,
    calculate_key_frequency_stats,
    parse_nested_path_string_for_rbql_preview_ui,
    format_nested_path_for_rbql_preview_ui,
    descend_into_nested_container
};
