// Import the tokenize_line function
const { tokenize_json_line, parse_json_objects, JsonTokenizerError, JsonSyntaxError, JsonIncompleteError } = require('./json_parse.js');
const rainbow_utils = require('./rainbow_utils.js');
const autodetect_json_dataset = require('./autodetect_json_dataset');
const fs = require('fs');
let num_json_tests_executed = 0;

let debug_mode = false;


function assert(condition, message) {
    if (!condition) {
        throw new Error(message ? `Assertion failed: ${message}` : 'Assertion failed');
    }
}


function assertEquals(actual, expected, message) {
    if (actual !== expected) {
        const baseMsg = `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
        throw new Error(message ? `${message}: ${baseMsg}` : baseMsg);
    }
}

function assertArraysAreEqual(a, b) {
    if (a.length != b.length) {
        let error_msg = `Arrays have different length: a.length = ${a.length}, b.length = ${b.length}\na: ${JSON.stringify(a)}\nb: ${JSON.stringify(b)}`;
        throw new Error(error_msg);
    }
    for (var i = 0; i < a.length; i++) {
        if (Array.isArray(a[i]) != Array.isArray(b[i])) {
            let error_msg = `Subarray mismatch: a[${i}] is array: ${Array.isArray(a[i])}, b[${i}] is array: ${Array.isArray(b[i])}`;
            throw new Error(error_msg);
        }
        if (Array.isArray(a[i])) {
            assertArraysAreEqual(a[i], b[i]);
        } else if (a[i] !== b[i]) {
            let error_msg = `Array mismatch at ${i} a[i] = ${a[i]}, b[i] = ${b[i]}`;
            throw new Error(error_msg);
        }
    }
}


function assertThrows(fn, message, expectedErrorType = null) {
    try {
        fn();
        throw new Error(message ? `Expected function to throw: ${message}` : 'Expected function to throw');
    } catch (e) {
        if (e.message.startsWith('Expected function to throw')) {
            throw e;
        }
        if (expectedErrorType && !(e instanceof expectedErrorType)) {
            throw new Error(`Expected ${expectedErrorType.name}, got ${e.constructor.name}${message ? `: ${message}` : ''}`);
        }
        // Expected error, test passes
    }
}

// Test registry
const allTests = [];
let testIdCounter = 1;


function test(name, fn) {
    const testId = testIdCounter++;
    allTests.push({ id: testId, name, fn });
}

function runTests(testIds = null, rethrowOnFailure = false) {
    let testsToRun = allTests;

    if (testIds && testIds.length > 0) {
        const idSet = new Set(testIds);
        testsToRun = allTests.filter(t => idSet.has(t.id));

        if (testsToRun.length === 0) {
            console.error('No tests found with the specified IDs');
            return;
        }
    }

    let passCount = 0;
    let failCount = 0;

    for (const { id, name, fn } of testsToRun) {
        try {
            fn();
            console.log(`OK [${id}]: ${name}`);
            passCount++;
        } catch (e) {
            console.error(`FAIL [${id}]: ${name}`);
            console.error(`  ${e.message}`);
            failCount++;
            if (rethrowOnFailure) {
                throw e;
            }
        }
    }

    console.log(`\nResults: ${passCount} passed, ${failCount} failed, ${testsToRun.length} total`);
}

function listTests() {
    console.log('Available tests:\n');
    for (const { id, name } of allTests) {
        console.log(`  [${id}] ${name}`);
    }
    console.log(`\nTotal: ${allTests.length} tests`);
}

// Define all tests
console.log('Registering tests...\n');


// Autodetect dataset tests.


function get_default(obj, key, default_value) {
    if (obj.hasOwnProperty(key))
        return obj[key];
    return default_value;
}

function process_test_case(test_case) {
    let test_name = test_case['test_name'];
    if (debug_mode) {
        console.log("test_name:" + test_name);
    }
    let root = test_case['root'];
    let expected_dataset_path = test_case['expected_dataset_path'];
    let min_dataset_size = get_default(test_case, 'min_dataset_size', 10);
    let dataset_path = autodetect_json_dataset.autodetect_dataset(root, min_dataset_size);
    if (expected_dataset_path === null) {
        assertEquals(null, dataset_path);
    } else {
        assertArraysAreEqual(expected_dataset_path, dataset_path);
    }
    num_json_tests_executed++;
}


function test_json_scenarios() {
    let tests_file_path = 'json_autodetect_unit_tests.json';
    let tests = JSON.parse(fs.readFileSync(tests_file_path, 'utf8'));
    let filtered_tests = tests.filter(t => get_default(t, 'skip_others', false));
    if (filtered_tests.length) {
        console.log('Using filtered tests');
        tests = filtered_tests;
    }
    for (let test_case of tests) {
        let flaky_repeat_count = get_default(test_case, 'flaky_repeat_count', 1);
        for (let i = 0; i < flaky_repeat_count; i++) {
            process_test_case(test_case);
        }
    }
    console.log(`Number of json json tests executed: ${num_json_tests_executed}`)
}

test('Test Dataset Autodetection', () => {
    test_json_scenarios();
});

test('Dataset key frequency stats counts keys and sorts by frequency then first-seen order', () => {
    const records = [
        { a: 1, b: 2, c: 3 },
        { b: 4, c: 5 },
        { b: 6, d: 7 }
    ];
    const stats = autodetect_json_dataset.calculate_dataset_key_frequency_stats(records);
    assertEquals(stats.length, 4);
    assertArraysAreEqual(stats[0].path, ['b']);
    assertEquals(stats[0].count, 3);
    assertArraysAreEqual(stats[1].path, ['c']);
    assertEquals(stats[1].count, 2);
    assertArraysAreEqual(stats[2].path, ['a']);
    assertEquals(stats[2].count, 1);
    assertArraysAreEqual(stats[3].path, ['d']);
    assertEquals(stats[3].count, 1);
});

test('Dataset key frequency stats collects nested leaf paths and treats arrays as single keys', () => {
    const records = [
        { id: 1, user: { name: 'Alice', city: 'NYC' }, tags: ['a', 'b'] },
        { id: 2, user: { name: 'Bob', city: 'LA' }, tags: ['c'] }
    ];
    const stats = autodetect_json_dataset.calculate_dataset_key_frequency_stats(records);
    assertEquals(stats.length, 4);
    assertArraysAreEqual(stats[0].path, ['id']);
    assertArraysAreEqual(stats[1].path, ['user', 'name']);
    assertArraysAreEqual(stats[2].path, ['user', 'city']);
    assertArraysAreEqual(stats[3].path, ['tags']);
    assertEquals(stats[0].count, 2);
});

test('Dataset key frequency stats ignores non-object records such as 2D arrays', () => {
    const records = [[1, 2], [3, 4]];
    const stats = autodetect_json_dataset.calculate_dataset_key_frequency_stats(records);
    assertEquals(stats.length, 0);
});

test('Top keys to highlight respects min_frequency, min_keys_count, and max_keys_count', () => {
    const records = [
        { k1: 1, k2: 2, k3: 3, k4: 4, rare: 5 },
        { k1: 1, k2: 2, k3: 3, k4: 4 },
        { k2: 2, k3: 3 }
    ];
    const top2 = autodetect_json_dataset.get_top_keys_to_highlight(records, 2, 2, 2);
    assertEquals(top2.length, 2);
    assertArraysAreEqual(top2[0], ['k2']);
    assertArraysAreEqual(top2[1], ['k3']);

    const tooFewKeys = autodetect_json_dataset.get_top_keys_to_highlight(records, 3, 3, 5);
    assertEquals(tooFewKeys.length, 0);

    const allFrequent = autodetect_json_dataset.get_top_keys_to_highlight(records, 2, 2, 5);
    assertEquals(allFrequent.length, 4);
    assertArraysAreEqual(allFrequent[0], ['k2']);
    assertArraysAreEqual(allFrequent[1], ['k3']);
    assertArraysAreEqual(allFrequent[2], ['k1']);
    assertArraysAreEqual(allFrequent[3], ['k4']);
});

test('Autodetect dataset + top keys excludes keys outside the detected dataset', () => {
    const root = {
        meta: { version: 1, title: 'x', extra: { a: 1, b: 2 } },
        other_small: [{ outer_k1: 1, outer_k2: 2 }],
        records: [
            { id: 1, name: 'Alice', score: 10 },
            { id: 2, name: 'Bob', score: 20 },
            { id: 3, name: 'Carol', score: 30 }
        ]
    };
    const dataset_path = autodetect_json_dataset.autodetect_dataset(root, 2);
    assertArraysAreEqual(dataset_path, ['records']);
    let dataset_records = root;
    for (let part of dataset_path) {
        dataset_records = dataset_records[part];
    }
    const top_keys = autodetect_json_dataset.get_top_keys_to_highlight(dataset_records, 2, 2, 5);
    assertEquals(top_keys.length, 3);
    assertArraysAreEqual(top_keys[0], ['id']);
    assertArraysAreEqual(top_keys[1], ['name']);
    assertArraysAreEqual(top_keys[2], ['score']);
});

test('Autodetect dataset rejects config-like package.json', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    const dataset_path = autodetect_json_dataset.autodetect_dataset(pkg, 2);
    assertEquals(dataset_path, null);
});


// Tokenize tests
test('Empty string returns empty array', () => {
    const result = tokenize_json_line('');
    assertEquals(result.length, 0);
});

test('Whitespace only returns empty array', () => {
    const result = tokenize_json_line('   \t  ');
    assertEquals(result.length, 0);
});

test('String token', () => {
    const result = tokenize_json_line('"hello world"');
    assertEquals(result.length, 1);
    assert(result[0].string);
    assertEquals(result[0].value, '"hello world"');
});

test('String with escaped characters', () => {
    const result = tokenize_json_line('"hello \\"world\\""');
    assertEquals(result.length, 1);
    assertEquals(result[0].value, '"hello \\"world\\""');
});

test('Integer number', () => {
    const result = tokenize_json_line('42');
    assertEquals(result.length, 1);
    assert(result[0].number);
    assertEquals(result[0].value, '42');
});

test('Negative number', () => {
    const result = tokenize_json_line('-42');
    assertEquals(result[0].value, '-42');
});

test('Decimal number', () => {
    const result = tokenize_json_line('3.14159');
    assertEquals(result[0].value, '3.14159');
});

test('Number with exponent', () => {
    const result = tokenize_json_line('1.23e-10');
    assertEquals(result[0].value, '1.23e-10');
});

test('Zero', () => {
    const result = tokenize_json_line('0');
    assertEquals(result[0].value, '0');
});

test('Boolean true', () => {
    const result = tokenize_json_line('true');
    assert(result[0].constant);
    assertEquals(result[0].value, 'true');
});

test('Boolean false', () => {
    const result = tokenize_json_line('false');
    assertEquals(result[0].value, 'false');
});

test('Null constant', () => {
    const result = tokenize_json_line('null');
    assertEquals(result[0].value, 'null');
});

test('BraceOpen token', () => {
    const result = tokenize_json_line('{');
    assert(result[0].brace_open);
});

test('BraceClose token', () => {
    const result = tokenize_json_line('}');
    assert(result[0].brace_close);
});

test('BracketOpen token', () => {
    const result = tokenize_json_line('[');
    assert(result[0].bracket_open);
});

test('BracketClose token', () => {
    const result = tokenize_json_line(']');
    assert(result[0].bracket_close);
});

test('Colon token', () => {
    const result = tokenize_json_line(':');
    assert(result[0].colon);
});

test('Comma token', () => {
    const result = tokenize_json_line(',');
    assert(result[0].comma);
});

test('Simple object structure', () => {
    const result = tokenize_json_line('{"key": "value"}');
    assertEquals(result.length, 5);
    assert(result[0].brace_open);
    assert(result[1].string);
    assert(result[2].colon);
    assert(result[3].string);
    assert(result[4].brace_close);
});

test('Simple array structure', () => {
    const result = tokenize_json_line('[1, 2, 3]');
    assertEquals(result.length, 7);
    assert(result[0].bracket_open);
    assert(result[1].number);
    assert(result[2].comma);
});

test('Mixed types', () => {
    const result = tokenize_json_line('[true, false, null, 42, "text"]');
    assertEquals(result.length, 11);
    assertEquals(result[1].value, 'true');
    assertEquals(result[3].value, 'false');
    assertEquals(result[5].value, 'null');
    assertEquals(result[7].value, '42');
    assertEquals(result[9].value, '"text"');
});

test('Whitespace handling', () => {
    const result = tokenize_json_line('  {  "key"  :  "value"  }  ');
    assertEquals(result.length, 5);
});

test('Token positions', () => {
    const result = tokenize_json_line('{"a": 1}');
    assertEquals(result[0].position, 0);
    assertEquals(result[1].position, 1);
    assertEquals(result[2].position, 4);
    assertEquals(result[3].position, 6);
    assertEquals(result[4].position, 7);
});

test('Invalid character throws error', () => {
    assertThrows(() => tokenize_json_line('@'), 'Should throw on invalid character', JsonTokenizerError);
});

test('Invalid character in middle throws error', () => {
    assertThrows(() => tokenize_json_line('{"key"@ "value"}'), 'Should throw on @ character', JsonTokenizerError);
});

test('Unclosed string throws error', () => {
    assertThrows(() => tokenize_json_line('"unclosed'), 'Should throw on unclosed string', JsonTokenizerError);
});

// Parse JSON objects tests
test('Parse empty object', () => {
    const result = parse_json_objects(['{}'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].node_type, 'OBJECT');
    assertEquals(result[0].children.length, 0);
});

test('Parse empty array', () => {
    const result = parse_json_objects(['[]'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].node_type, 'ARRAY');
    assertEquals(result[0].children.length, 0);
});

test('Parse simple object with one key-value', () => {
    const result = parse_json_objects(['{"name": "John"}'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].children.length, 1);
    assertEquals(result[0].children[0].parent_key, '"name"');
    assertEquals(result[0].children[0].value, '"John"');
});

test('Parse object with multiple keys', () => {
    const result = parse_json_objects(['{"name": "John", "age": 30, "active": true}'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].children.length, 3);
    assertEquals(result[0].children[0].parent_key, '"name"');
    assertEquals(result[0].children[1].parent_key, '"age"');
    assertEquals(result[0].children[2].parent_key, '"active"');
});

test('Parse simple array with scalars', () => {
    const result = parse_json_objects(['[1, 2, 3]'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].children.length, 3);
    assertEquals(result[0].children[0].parent_array_index, 0);
    assertEquals(result[0].children[1].parent_array_index, 1);
    assertEquals(result[0].children[2].parent_array_index, 2);
    assertEquals(result[0].children[0].value, '1');
});

test('Parse nested object', () => {
    const result = parse_json_objects(['{"person": {"name": "John", "age": 30}}'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].children.length, 1);
    assertEquals(result[0].children[0].node_type, 'OBJECT');
    assertEquals(result[0].children[0].children.length, 2);
});

test('Parse nested array', () => {
    const result = parse_json_objects(['[[1, 2], [3, 4]]'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].children.length, 2);
    assertEquals(result[0].children[0].node_type, 'ARRAY');
    assertEquals(result[0].children[0].children.length, 2);
});

test('Parse array of objects', () => {
    const result = parse_json_objects(['[{"id": 1}, {"id": 2}]'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].children.length, 2);
    assertEquals(result[0].children[0].node_type, 'OBJECT');
    assertEquals(result[0].children[1].node_type, 'OBJECT');
});

test('Parse object with array value', () => {
    const result = parse_json_objects(['{"tags": ["red", "blue"]}'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].children[0].node_type, 'ARRAY');
    assertEquals(result[0].children[0].children.length, 2);
});

test('Parse multiple objects on separate lines', () => {
    const result = parse_json_objects(['{"id": 1}', '{"id": 2}'], [1, 2]);
    assertEquals(result.length, 2);
    assertEquals(result[0].children[0].value, '1');
    assertEquals(result[1].children[0].value, '2');
});

test('Parse object with all scalar types', () => {
    const result = parse_json_objects(['{"str": "text", "num": 42, "bool": true, "null": null}'], [1]);
    assertEquals(result[0].children.length, 4);
    assertEquals(result[0].children[0].value, '"text"');
    assertEquals(result[0].children[1].value, '42');
    assertEquals(result[0].children[2].value, 'true');
    assertEquals(result[0].children[3].value, 'null');
});

test('Parse deeply nested structure', () => {
    const result = parse_json_objects(['{"a": {"b": {"c": {"d": 1}}}}'], [1]);
    assertEquals(result.length, 1);
    let node = result[0].children[0];
    assertEquals(node.node_type, 'OBJECT', 'Level 1');
    node = node.children[0];
    assertEquals(node.node_type, 'OBJECT', 'Level 2');
    node = node.children[0];
    assertEquals(node.node_type, 'OBJECT', 'Level 3');
    node = node.children[0];
    assertEquals(node.node_type, 'SCALAR', 'Level 4');
    assertEquals(node.value, '1');
    assertEquals(node.parent_key, '"d"');
    assertEquals(node.parent_key_position.line, 1);
    assertEquals(node.parent_key_position.character, 19);
});

test('Parse with line numbers', () => {
    const result = parse_json_objects(['{"key": "value"}'], [42]);
    assertEquals(result[0].start_position.line, 42);
});

test('Parse mixed valid and invalid content', () => {
    assertThrows(() => parse_json_objects(['garbage', '{"valid": 1}', 'more garbage'], [1, 2, 3]), 'Should throw on garbage', JsonTokenizerError);
});

test('Error on missing colon', () => {
    assertThrows(() => parse_json_objects(['{"key" "value"}'], [1]), 'Should throw on missing colon', JsonSyntaxError);
});

test('Error on missing comma in object', () => {
    assertThrows(() => parse_json_objects(['{"a": 1 "b": 2}'], [1]), 'Should throw on missing comma', JsonSyntaxError);
});

test('Error on missing comma in array', () => {
    assertThrows(() => parse_json_objects(['[1 2 3]'], [1]), 'Should throw on missing comma in array', JsonSyntaxError);
});

test('Error on trailing comma in object', () => {
    assertThrows(() => parse_json_objects(['{"key": "value",}'], [1]), 'Should throw on trailing comma', JsonSyntaxError);
});

test('Error on mismatched brackets', () => {
    assertThrows(() => parse_json_objects(['{"key": [1, 2}'], [1]), 'Should throw on mismatched brackets', JsonSyntaxError);
});

test('Parse empty object in array', () => {
    const result = parse_json_objects(['[{}]'], [1]);
    assertEquals(result[0].children[0].node_type, 'OBJECT');
    assertEquals(result[0].children[0].children.length, 0);
});

test('Parse empty array in object', () => {
    const result = parse_json_objects(['{"arr": []}'], [1]);
    assertEquals(result[0].children[0].node_type, 'ARRAY');
    assertEquals(result[0].children[0].children.length, 0);
});

test('Parse with leading incomplete JSON', () => {
    const text = `    "incomplete": "value"}
{"id": 1}
{"id": 2}`;
    const lines = text.split('\n');
    const line_nums = lines.map((_, i) => i + 1);
    const result = parse_json_objects(lines, line_nums);
    assertEquals(result.length, 2);
    assertEquals(result[0].children[0].value, '1');
    assertEquals(result[1].children[0].value, '2');
});

test('Parse with trailing incomplete object JSON', () => {
    const text = `{"id": 1}
{"id": 2}
{"incomplete": `;
    const lines = text.split('\n');
    const line_nums = lines.map((_, i) => i + 1);
    const result = parse_json_objects(lines, line_nums);
    assertEquals(result.length, 2);
    assertEquals(result[0].children[0].value, '1');
    assertEquals(result[1].children[0].value, '2');
});

test('Parse with trailing incomplete array JSON', () => {
    const text = `{"id": 1}
{"id": 2}
["incomplete", `;
    const lines = text.split('\n');
    const line_nums = lines.map((_, i) => i + 1);
    const result = parse_json_objects(lines, line_nums);
    assertEquals(result.length, 2);
    assertEquals(result[0].children[0].value, '1');
    assertEquals(result[1].children[0].value, '2');
});

test('Parse with both leading and trailing incomplete JSON', () => {
    const text = `    "leading": "incomplete"}
{"id": 1}
{"id": 2}
{"id": 3}
{"trailing": "incomplete"`;
    const lines = text.split('\n');
    const line_nums = lines.map((_, i) => i + 1);
    const result = parse_json_objects(lines, line_nums);
    assertEquals(result.length, 3);
    assertEquals(result[0].children[0].value, '1');
    assertEquals(result[1].children[0].value, '2');
    assertEquals(result[2].children[0].value, '3');
});

test('Parse with indented incomplete leading JSON', () => {
    const text = `        "key": "value",
        "another": 123
    }
{"valid": true}`;
    const lines = text.split('\n');
    const line_nums = lines.map((_, i) => i + 1);
    const result = parse_json_objects(lines, line_nums);
    assertEquals(result.length, 1);
    assertEquals(result[0].children[0].value, 'true');
});

test('Parse multiline object with leading incomplete', () => {
    const text = `}
{
    "name": "John",
    "age": 30
}
{
    "name": "Jane",
    "age": 25
}`;
    const lines = text.split('\n');
    const line_nums = lines.map((_, i) => i + 1);
    const result = parse_json_objects(lines, line_nums);
    assertEquals(result.length, 2);
    assertEquals(result[0].children.length, 2);
    assertEquals(result[0].children[0].value, '"John"');
    assertEquals(result[1].children[0].value, '"Jane"');
});

test('Leading Trailing Incomplete', () => {
    const text = `"key": {"id": "before1"}},
    {"id": "before2"},
    {"id": "before3"}
]
{
    "id": "inside1"
}
{
    "id": "inside2"
}
[  {"id": "after1"},
   {
        "key": {"id": "after2"},
        "key": {"id": "after3"},
        "key": [ {"id": "after4"},

`;
    const lines = text.split('\n');
    const line_nums = lines.map((_, i) => i + 1);
    const result = parse_json_objects(lines, line_nums);
    assertEquals(result.length, 9);
    assertEquals(result[0].children[0].value, '"before1"');
    assertEquals(result[0].relative_depth, 2);
    assertEquals(result[1].children[0].value, '"before2"');
    assertEquals(result[1].relative_depth, 1);
    assertEquals(result[2].children[0].value, '"before3"');
    assertEquals(result[3].children[0].value, '"inside1"');
    assertEquals(result[3].relative_depth, 0);
    assertEquals(result[4].children[0].value, '"inside2"');
    assertEquals(result[5].children[0].value, '"after1"');
    assertEquals(result[6].children[0].value, '"after2"');
    assertEquals(result[7].children[0].value, '"after3"');
    assertEquals(result[8].children[0].value, '"after4"');
    assertEquals(result[8].relative_depth, 3);
});



test('Parse with invalid syntax in middle', () => {
    // Full object grouping pre-processing should allow to skip the incomplete array in the middle.
    // Not that this is the right behaviour though.
    // Would be better to throw a syntax error, but we don't check incomplete objects for syntax issues.
    const text = `{"id": 1}
[1, 2, 3
{"id": 2}`;
    const lines = text.split('\n');
    const line_nums = lines.map((_, i) => i + 1);
    const result = parse_json_objects(lines, line_nums);
    assertEquals(result.length, 2);
});

test('Parse with empty lines between objects', () => {
    const text = `{"id": 1}

{"id": 2}

{"id": 3}`;
    const lines = text.split('\n');
    const line_nums = lines.map((_, i) => i + 1);
    const result = parse_json_objects(lines, line_nums);
    assertEquals(result.length, 3);
    assertEquals(result[0].children[0].value, '1');
    assertEquals(result[1].children[0].value, '2');
    assertEquals(result[2].children[0].value, '3');
});

// rainbow_utils tests - get_path_signature
test('get_path_signature joins path with arrow separator', () => {
    const result = rainbow_utils.get_path_signature(['foo', 'bar', 'baz']);
    assertEquals(result, 'foo->bar->baz');
});

test('get_path_signature returns null for null input', () => {
    const result = rainbow_utils.get_path_signature(null);
    assertEquals(result, null);
});

test('get_path_signature handles single element path', () => {
    const result = rainbow_utils.get_path_signature(['foo']);
    assertEquals(result, 'foo');
});

test('get_path_signature handles empty array', () => {
    const result = rainbow_utils.get_path_signature([]);
    assertEquals(result, '');
});

// rainbow_utils tests - calculate_key_frequency_stats (tests collect_keys_from_node indirectly)
test('frequency stats collects keys from simple object', () => {
    const lines = ['{"name": "Alice", "age": 30}'];
    const line_nums = [0];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    assertEquals(stats.length, 2);
    assertEquals(stats[0].path.join('->'), '"name"');
    assertEquals(stats[0].count, 1);
    assertEquals(stats[1].path.join('->'), '"age"');
    assertEquals(stats[1].count, 1);
});

test('frequency stats counts repeated keys across multiple objects', () => {
    const lines = ['{"name": "Alice"}', '{"name": "Bob"}', '{"name": "Charlie"}'];
    const line_nums = [0, 1, 2];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    assertEquals(stats.length, 1);
    assertEquals(stats[0].path.join('->'), '"name"');
    assertEquals(stats[0].count, 3);
});

test('frequency stats collects nested keys with full path', () => {
    const lines = ['{"user": {"name": "Alice", "address": {"city": "NYC"}}}'];
    const line_nums = [0];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    const paths = stats.map(s => s.path.join('->'));
    assert(paths.includes('"user"'), 'Should include "user"');
    assert(paths.includes('"user"->"name"'), 'Should include "user"->"name"');
    assert(paths.includes('"user"->"address"'), 'Should include "user"->"address"');
    assert(paths.includes('"user"->"address"->"city"'), 'Should include "user"->"address"->"city"');
});

test('frequency stats does not create path entries for array elements', () => {
    const lines = ['{"items": [1, 2, 3]}'];
    const line_nums = [0];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    assertEquals(stats.length, 1);
    assertEquals(stats[0].path.join('->'), '"items"');
});

test('frequency stats collects keys from objects inside arrays', () => {
    const lines = ['{"items": [{"id": 1}, {"id": 2}]}'];
    const line_nums = [0];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    const paths = stats.map(s => s.path.join('->'));
    assert(paths.includes('"items"'), 'Should include "items"');
    assert(paths.includes('"items"->"id"'), 'Should include "items"->"id"');
    
    const idStat = stats.find(s => s.path.join('->') === '"items"->"id"');
    assertEquals(idStat.count, 2);
});

test('frequency stats sorts by frequency descending', () => {
    const lines = ['{"a": 1, "b": 2}', '{"b": 3}', '{"b": 4}'];
    const line_nums = [0, 1, 2];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    assertEquals(stats[0].path.join('->'), '"b"');
    assertEquals(stats[0].count, 3);
    assertEquals(stats[1].path.join('->'), '"a"');
    assertEquals(stats[1].count, 1);
});

test('frequency stats preserves first-seen order for ties', () => {
    const lines = ['{"first": 1, "second": 2, "third": 3}'];
    const line_nums = [0];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    assertEquals(stats.length, 3);
    assertEquals(stats[0].path.join('->'), '"first"');
    assertEquals(stats[1].path.join('->'), '"second"');
    assertEquals(stats[2].path.join('->'), '"third"');
});

test('frequency stats returns empty array for invalid JSON', () => {
    const lines = ['not valid json'];
    const line_nums = [0];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    assertEquals(stats.length, 0);
});

test('frequency stats returns empty array for empty input', () => {
    const stats = rainbow_utils.calculate_key_frequency_stats([], []);
    assertEquals(stats.length, 0);
});

test('frequency stats handles deeply nested structures', () => {
    const lines = ['{"a": {"b": {"c": {"d": 1}}}}'];
    const line_nums = [0];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    const paths = stats.map(s => s.path.join('->'));
    assert(paths.includes('"a"'), 'Should include "a"');
    assert(paths.includes('"a"->"b"'), 'Should include "a"->"b"');
    assert(paths.includes('"a"->"b"->"c"'), 'Should include "a"->"b"->"c"');
    assert(paths.includes('"a"->"b"->"c"->"d"'), 'Should include "a"->"b"->"c"->"d"');
});

test('frequency stats handles mixed arrays and objects', () => {
    const lines = ['{"data": [{"items": [{"id": 1}]}, {"items": [{"id": 2}]}]}'];
    const line_nums = [0];
    const stats = rainbow_utils.calculate_key_frequency_stats(lines, line_nums);
    
    const idStat = stats.find(s => s.path.join('->') === '"data"->"items"->"id"');
    assert(idStat, 'Should find "data"->"items"->"id"');
    assertEquals(idStat.count, 2);
});

// Nested path helper tests
test('parse_nested_path_string_for_rbql_preview_ui handles root, dot paths, brackets, and JSON arrays', () => {
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui(''), []);
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('.'), []);
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('records'), ['records']);
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('level0.foobar_ds'), ['level0', 'foobar_ds']);
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('.level0.foobar_ds.'), ['level0', 'foobar_ds']);
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('datasets[2].data'), ['datasets', 2, 'data']);
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('datasets.[2].data'), ['datasets', 2, 'data']);
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('[0].items'), [0, 'items']);
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('["foo.bar", "ds"]'), ['foo.bar', 'ds']);
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('[0]'), [0]);
});

test('parse_nested_path_string_for_rbql_preview_ui rejects malformed subscripts', () => {
    assertThrows(() => rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('datasets[abc].data'));
    assertThrows(() => rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('datasets[2.data'));
    assertThrows(() => rainbow_utils.parse_nested_path_string_for_rbql_preview_ui('datasets]2[.data'));
});

test('format_nested_path_for_rbql_preview_ui formats simple paths and JSON-encodes special keys', () => {
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui([]), '');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(null), '');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(['records']), 'records');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(['level0', 'foobar_ds']), 'level0.foobar_ds');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(['datasets', 2, 'data']), 'datasets[2].data');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(['foo.bar', 'ds']), '["foo.bar","ds"]');
    assertArraysAreEqual(rainbow_utils.parse_nested_path_string_for_rbql_preview_ui(rainbow_utils.format_nested_path_for_rbql_preview_ui(['foo.bar', 'ds'])), ['foo.bar', 'ds']);
});

test('descend_into_nested_container descends into arrays and objects and throws on primitives/missing keys', () => {
    const root = { level0: { rows: [{ id: 1 }, { id: 2 }], meta: { v: 1 } } };
    assertEquals(rainbow_utils.descend_into_nested_container(root, ['level0', 'rows']).length, 2);
    assertEquals(rainbow_utils.descend_into_nested_container(root, ['level0', 'meta']).v, 1);
    assertEquals(rainbow_utils.descend_into_nested_container(root, []), root);
    assertThrows(() => rainbow_utils.descend_into_nested_container(root, ['level0', 'missing']));
    assertThrows(() => rainbow_utils.descend_into_nested_container(root, ['level0', 'meta', 'v']));
});

// Parse command line arguments
const args = process.argv.slice(2);

if (args.length > 0) {
    if (args[0] === '--list' || args[0] === '-l') {
        listTests();
    } else if (args[0] === '--help' || args[0] === '-h') {
        console.log('Usage: node unit_tests.js [options] [test_ids...]');
        console.log('\nOptions:');
        console.log('  --list, -l       List all available tests with their IDs');
        console.log('  --help, -h       Show this help message');
        console.log('  --fail-fast, -f  Stop on first failure and rethrow the error');
        console.log('\nExamples:');
        console.log('  node unit_tests.js              # Run all tests');
        console.log('  node unit_tests.js 1 5 10       # Run tests with IDs 1, 5, and 10');
        console.log('  node unit_tests.js --list       # List all tests');
        console.log('  node unit_tests.js -f           # Run all tests, stop on first failure');
        console.log('  node unit_tests.js -f 1 5 10    # Run specific tests, stop on first failure');
    } else {
        let rethrowOnFailure = false;
        let testIdArgs = args;
        
        // Check for fail-fast flag
        if (args[0] === '--fail-fast' || args[0] === '-f') {
            rethrowOnFailure = true;
            testIdArgs = args.slice(1);
        }

        let testIds = null;
        
        if (testIdArgs.length === 0) {
            console.log(`Running all tests${rethrowOnFailure ? ' (fail-fast mode)' : ''}...\n`);
        } else {
            // Parse test IDs
            testIds = testIdArgs.map(arg => {
                const id = parseInt(arg, 10);
                if (isNaN(id)) {
                    console.error(`Invalid test ID: ${arg}`);
                    process.exit(1);
                }
                return id;
            });
            console.log(`Running ${testIds.length} selected test(s)${rethrowOnFailure ? ' (fail-fast mode)' : ''}...\n`);
        }
        runTests(testIds, rethrowOnFailure);
    }
} else {
    console.log('Running all tests...\n');
    runTests();
}
