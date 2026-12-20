//  JSON Autodetection algorithm for small files, such as vscode docs - "big" files should always be streams anyway because they won't fit in the memory:
//  -- Determine if we have a single object or a stream. We can try to load the whole file as json it should fail fast if it is not a single object.
//  ---- Failure - stream
//  ------ Use stream iterator
//  ---- Success - single object
//  ------ Check if the root object is array.
//  -------- Yes - array
//  ---------- Use streaming iterator in unwrap mode or nested iterator
//  -------- No - object
//  ---------- Apply nested dataset autodetection algorithm (see below)
//
//
// MVP version of dataset autodetection algorithm - we will not try to autodetect kv - datasets instead we adopt the following rules:
// The dataset root must always be an array.
// A subarray can't be a dataset.
// The array must be 2 dimensional i.e. array with primitive elements doesn't count.
// If the array has array elements - they must all be of the same length. (This might be optional actually - in csv we allow variable-length rows although not for autodetection!)
// Number of different attrs must be at least 2 (each appearing at least min_dataset_size times).
// More than 50% of all leaf entries/keys in the JSON document must be inside the dataset (which also guarantees at most one candidate dataset exists).
//

function is_primitive(target) {
    return target !== Object(target);
}


function collect_key_paths(object_root) {
    // Invariant: object_root - is always an object (it is not a primitive and not an array).
    // Perhaps more depply nested keys should be accounted with a discount weight i.e. consider giving preference shallow datasets over deeply nested.
    let result = [];
    for (let [key, val] of Object.entries(object_root)) {
        if (is_primitive(val) || Array.isArray(val)) {
            // Arrays inside a record is also a valid SQL db concept, but the array itself is a single column (unless unnested).
            // Therefore we count arrays only once for the purpose of the dataset weight estimation.
            result.push([key]);
        } else {
            let sub_key_paths = collect_key_paths(val);
            for (let key_path of sub_key_paths) {
                result.push([key].concat(key_path));
            }
        }
    }
    return result;
}


function count_entries(node) {
    if (is_primitive(node)) {
        return 1;
    }
    if (Array.isArray(node)) {
        if (node.length === 0) {
            return 1;
        }
        let total = 0;
        for (let child of node) {
            total += count_entries(child);
        }
        return total;
    }
    let values = Object.values(node);
    if (values.length === 0) {
        return 1;
    }
    let total = 0;
    for (let val of values) {
        total += count_entries(val);
    }
    return total;
}


function is_valid_dataset_array(root, min_dataset_size, min_keys_count=2) {
    let two_dim_array_row_length = 0;
    let key_frequency_stats = null;
    let first = true;
    if (root.length < min_dataset_size) {
        // For CSV we also don't autodetect datasets (without explicit .csv extension) if they are too small.
        return false;
    }
    for (let child of root) {
        if (is_primitive(child)) {
            return false; // Dataset root array must be 2 dimensional i.e. it can't have primitive elements.
        }
        if (first) {
            if (Array.isArray(child)) {
                two_dim_array_row_length = child.length;
            } else {
                key_frequency_stats = new Map();
            }
            first = false;
        }
        if (two_dim_array_row_length) {
            if (!Array.isArray(child)) {
                // We don't allow mixed-row datasets for autodetection i.e. rows must be all arrays or all objects.
                return false;
            }
            if (child.length != two_dim_array_row_length) {
                // Subarrays must be all of the same length (for the purpose of autodetection).
                return false;
            }
        }
        if (key_frequency_stats !== null) {
            if (Array.isArray(child)) {
                // We don't allow mixed-row datasets for autodetection i.e. rows must be all arrays or all objects.
                return false;
            }
            let key_paths = collect_key_paths(child);
            for (let kp of key_paths) {
                let kp_signature = JSON.stringify(kp);
                let existing_frequency = key_frequency_stats.has(kp_signature) ? key_frequency_stats.get(kp_signature) : 0;
                key_frequency_stats.set(kp_signature, existing_frequency + 1);
            }
        }
    }
    if (two_dim_array_row_length > 1) {
        // We are not interested in single-element array case because it is trivial essentially 1-d and also non-highlightable.
        return true;
    }
    if (key_frequency_stats !== null) {
        let frequent_keys_count = 0;
        for (let freq of key_frequency_stats.values()) {
            if (freq >= min_dataset_size) {
                frequent_keys_count += 1;
            }
        }
        // We are not interested in single-attribute case because it is trivial essentially 1-d and also non-highlightable.
        return frequent_keys_count >= min_keys_count;
    }
    return false;
}


function autodetect_dataset(root, min_dataset_size, min_keys_count=2) { // Returns dataset_path (string[]) or null.
    // Autodetection algorithm is best effort and guaranteed to be deterministic.
    // Because we require > 50% of all entries to be inside the dataset, at most one child at each level can qualify.
    if (is_primitive(root)) {
        return null;
    }
    if (Array.isArray(root)) {
        return is_valid_dataset_array(root, min_dataset_size, min_keys_count) ? [] : null;
    }
    let total_entries = count_entries(root);
    let majority_val = root;
    let path = [];
    // Descend following majority route until we find the first array element.
    while (!is_primitive(majority_val) && !Array.isArray(majority_val)) {
        let majority_key = null;
        for (let [key, val] of Object.entries(majority_val)) {
            if (count_entries(val) * 2 > total_entries) {
                // We always descend following the majority key route which is guaranteed to be unique (becaus it is majority so all others are minority routes).
                majority_key = key;
                majority_val = val;
                break;
            }
        }
        if (majority_key === null) {
            return null;
        }
        path.push(majority_key);
    }
    if (Array.isArray(majority_val) && is_valid_dataset_array(majority_val, min_dataset_size, min_keys_count)) {
        return path;
    }
    return null;
}

function calculate_dataset_key_frequency_stats(dataset_records) {
    if (!Array.isArray(dataset_records)) {
        return [];
    }
    let freq_map = new Map();
    for (let record of dataset_records) {
        if (is_primitive(record) || Array.isArray(record)) {
            continue;
        }
        let key_paths = collect_key_paths(record);
        for (let kp of key_paths) {
            let kp_signature = JSON.stringify(kp);
            if (freq_map.has(kp_signature)) {
                freq_map.get(kp_signature).count += 1;
            } else {
                freq_map.set(kp_signature, { count: 1, order: freq_map.size, path: kp });
            }
        }
    }
    let sorted_stats = Array.from(freq_map.values()).sort((a, b) => {
        if (b.count !== a.count) {
            return b.count - a.count;
        }
        return a.order - b.order;
    });
    return sorted_stats.map(item => ({ path: item.path, count: item.count }));
}


function get_top_keys_to_highlight(dataset_records, min_frequency, min_keys_count, max_keys_count) {
    let frequency_stats = calculate_dataset_key_frequency_stats(dataset_records);
    frequency_stats = frequency_stats.filter(stat => stat.count >= min_frequency);
    if (frequency_stats.length < min_keys_count) {
        return [];
    }
    return frequency_stats.slice(0, max_keys_count).map(stat => stat.path);
}


module.exports.autodetect_dataset = autodetect_dataset;
module.exports.calculate_dataset_key_frequency_stats = calculate_dataset_key_frequency_stats;
module.exports.get_top_keys_to_highlight = get_top_keys_to_highlight;
