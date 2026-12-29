// Import the tokenize_line function
const { tokenize_json_line, parse_json_objects, JsonTokenizerError, JsonSyntaxError, JsonIncompleteError } = require('./json_parse.js');
const document_model = require('./json_document_model.js');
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
    assertEquals(result[0].children[0].raw_parent_key, '"name"');
    assertEquals(result[0].children[0].parent_key, 'name');
    assertEquals(result[0].children[0].value, '"John"');
});

test('Parse object with multiple keys', () => {
    const result = parse_json_objects(['{"name": "John", "age": 30, "active": true}'], [1]);
    assertEquals(result.length, 1);
    assertEquals(result[0].children.length, 3);
    assertEquals(result[0].children[0].raw_parent_key, '"name"');
    assertEquals(result[0].children[0].parent_key, 'name');
    assertEquals(result[0].children[1].raw_parent_key, '"age"');
    assertEquals(result[0].children[1].parent_key, 'age');
    assertEquals(result[0].children[2].raw_parent_key, '"active"');
    assertEquals(result[0].children[2].parent_key, 'active');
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
    assertEquals(node.raw_parent_key, '"d"');
    assertEquals(node.parent_key, 'd');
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

// Nested path helper tests
test('format_nested_path_for_rbql_preview_ui formats simple paths and JSON-encodes special keys', () => {
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui([]), '');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(null), '');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(['records']), 'records');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(['level0', 'foobar_ds']), 'level0.foobar_ds');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(['datasets', 2, 'data']), 'datasets[2].data');
    assertEquals(rainbow_utils.format_nested_path_for_rbql_preview_ui(['foo.bar', 'ds']), '["foo.bar","ds"]');
});

test('descend_into_nested_container descends into arrays and objects and throws on primitives/missing keys', () => {
    const root = { level0: { rows: [{ id: 1 }, { id: 2 }], meta: { v: 1 } } };
    assertEquals(rainbow_utils.descend_into_nested_container(root, ['level0', 'rows']).length, 2);
    assertEquals(rainbow_utils.descend_into_nested_container(root, ['level0', 'meta']).v, 1);
    assertEquals(rainbow_utils.descend_into_nested_container(root, []), root);
    assertThrows(() => rainbow_utils.descend_into_nested_container(root, ['level0', 'missing']));
    assertThrows(() => rainbow_utils.descend_into_nested_container(root, ['level0', 'meta', 'v']));
});

test('find_container_path_at_position locates containers on keys, colons, brackets, nested indices, and returns null on scalars', () => {
    const lines = [
        '{',
        '  "first": [',
        '    {"id": 1, "name": "a"},',
        '    {"id": 2, "name": "b"}',
        '  ],',
        '  "groups": [',
        '    {"items": [{"x": 10}, {"x": 20}]}',
        '  ],',
        '  "kv": {"alice": {"age": 30}},',
        '  "title": "hello"',
        '}'
    ];
    const line_nums = lines.map((_, idx) => idx);
    const full_objects = parse_json_objects(lines, line_nums);
    assertEquals(full_objects.length, 1);
    const root = full_objects[0];

    // Root opening brace
    assertArraysAreEqual(rainbow_utils.find_container_path_at_position(root, { line: 0, character: 0 }), []);
    // Cursor on array key "first"
    assertArraysAreEqual(rainbow_utils.find_container_path_at_position(root, { line: 1, character: 4 }), ['first']);
    // Cursor on colon/space between "first" and '['
    assertArraysAreEqual(rainbow_utils.find_container_path_at_position(root, { line: 1, character: 10 }), ['first']);
    // Cursor on '[' of "first"
    assertArraysAreEqual(rainbow_utils.find_container_path_at_position(root, { line: 1, character: 11 }), ['first']);
    // Cursor on comma after first element inside "first" array
    assertArraysAreEqual(rainbow_utils.find_container_path_at_position(root, { line: 2, character: 26 }), ['first']);
    // Cursor on '{' of element 0 inside "first"
    assertArraysAreEqual(rainbow_utils.find_container_path_at_position(root, { line: 2, character: 4 }), ['first', 0]);
    // Cursor on scalar key "id" inside element 0 -> null
    assertEquals(rainbow_utils.find_container_path_at_position(root, { line: 2, character: 6 }), null);
    // Cursor on scalar value "a" -> null
    assertEquals(rainbow_utils.find_container_path_at_position(root, { line: 2, character: 23 }), null);
    // Cursor on nested array key "items" inside groups[0]
    assertArraysAreEqual(rainbow_utils.find_container_path_at_position(root, { line: 6, character: 7 }), ['groups', 0, 'items']);
    // Cursor on KV object key "kv"
    assertArraysAreEqual(rainbow_utils.find_container_path_at_position(root, { line: 8, character: 3 }), ['kv']);
    // Cursor on top-level scalar "title": "hello" -> null
    assertEquals(rainbow_utils.find_container_path_at_position(root, { line: 9, character: 4 }), null);
    assertEquals(rainbow_utils.find_container_path_at_position(root, { line: 9, character: 14 }), null);
});

test('find_node_by_path locates root, nested keys, array indices, and returns null on missing paths', () => {
    const lines = [
        '{',
        '  "meta": {"v": 1},',
        '  "groups": [',
        '    {"items": [{"x": 10}, {"x": 20}]}',
        '  ]',
        '}'
    ];
    const full_objects = parse_json_objects(lines, lines.map((_, idx) => idx));
    assertEquals(full_objects.length, 1);
    const root = full_objects[0];

    assertEquals(rainbow_utils.find_node_by_path(root, []), root);
    const items_node = rainbow_utils.find_node_by_path(root, ['groups', 0, 'items']);
    assert(items_node !== null);
    assertEquals(items_node.node_type, 'ARRAY');
    assertEquals(items_node.start_position.line, 3);
    assertEquals(items_node.end_position.line, 3);
    assertEquals(rainbow_utils.find_node_by_path(root, ['groups', 1, 'items']), null);
    assertEquals(rainbow_utils.find_node_by_path(root, ['missing']), null);
});

// AI-GENERATED UNIT TEST
test('document_model reverse lookup for nested object and array', () => {
    const lines = [
        '{',
        '  "meta": {"v": 1, "0": {}},',
        '  "rows": [',
        '    ["Alice", 34],',
        '    ["Bob", 28]',
        '  ]',
        '}'
    ];
    const model = document_model.build_document_model(lines, lines.map((_, idx) => idx));
    assertEquals(model.is_single_root, true);
    assertEquals(model.root_count, 1);

    // String key "0" stays a string segment distinct from numeric array index 0
    const str_zero = model.get_active_path_node_at_position({ line: 1, character: 24 });
    assert(str_zero !== null);
    assertArraysAreEqual(str_zero.toArray(), ['meta', '0']);
    assertEquals(str_zero.node_type, 'OBJECT');

    // Reverse lookup across start/end/parent boundaries
    const inside_row0 = model.get_active_path_node_at_position({ line: 3, character: 6 });
    assert(inside_row0 !== null);
    assertArraysAreEqual(inside_row0.toArray(), ['rows', 0]);
    assertEquals(inside_row0.node_type, 'ARRAY');
    assertEquals(inside_row0.depth, 2);
    assertEquals(inside_row0.start.line, 3);
    assertEquals(inside_row0.start.character, 4);

    // Exactly on closing ']' (inclusive) is still inside row 0
    const on_row0_close = model.get_active_path_node_at_position({ line: 3, character: 16 });
    assert(on_row0_close !== null);
    assertArraysAreEqual(on_row0_close.toArray(), ['rows', 0]);

    // Immediately after closing ']' (exclusive end) is back in 'rows'
    const after_row0 = model.get_active_path_node_at_position({ line: 3, character: 17 });
    assert(after_row0 !== null);
    assertArraysAreEqual(after_row0.toArray(), ['rows']);
    assertEquals(after_row0.depth, 1);

    // Start of line between rows is inside 'rows'
    const between_rows = model.get_active_path_node_at_position({ line: 4, character: 0 });
    assert(between_rows !== null);
    assertArraysAreEqual(between_rows.toArray(), ['rows']);

    // Outside root after closing '}'
    assertEquals(model.get_active_path_node_at_position({ line: 6, character: 1 }), null);
});

// AI-GENERATED UNIT TEST
test('document_model handles 2D array root and stream of arrays', () => {
    const lines_2d = [
        '[',
        '  ["Alice", 34],',
        '  ["Bob", 28]',
        ']'
    ];
    const model_2d = document_model.build_document_model(lines_2d, lines_2d.map((_, idx) => idx));
    assertEquals(model_2d.is_single_root, true);
    assertEquals(model_2d.root_count, 1);
    assertArraysAreEqual(model_2d.get_active_path_node_at_position({ line: 1, character: 5 }).toArray(), [0]);
    assertArraysAreEqual(model_2d.get_active_path_node_at_position({ line: 2, character: 0 }).toArray(), []);
    assertArraysAreEqual(model_2d.get_active_path_node_at_position({ line: 2, character: 5 }).toArray(), [1]);

    const stream_lines = [
        '["Alice", 34]',
        '["Bob", 28]'
    ];
    const stream_model = document_model.build_document_model(stream_lines, stream_lines.map((_, idx) => idx));
    assertEquals(stream_model.is_single_root, false);
    assertEquals(stream_model.root_count, 2);

    const rec0 = stream_model.get_active_path_node_at_position({ line: 0, character: 3 });
    assert(rec0 !== null);
    assertEquals(rec0.root_index, 0);
    assertArraysAreEqual(rec0.toArray(), []);
    assertEquals(stream_model.get_active_path_node_at_position({ line: 1, character: 0 }).root_index, 1);
});

// AI-GENERATED UNIT TEST
test('document_model handles empty containers, empty input, and syntax errors', () => {
    const empty_model = document_model.build_document_model(['   ', ''], [0, 1]);
    assertEquals(empty_model.is_single_root, false);
    assertEquals(empty_model.root_count, 0);
    assertEquals(empty_model.reverse_events.length, 0);
    assertEquals(empty_model.get_event_index_covering_position({ line: 0, character: 0 }), -1);
    assertEquals(empty_model.get_object_start_event_index_at_position({ line: 0, character: 0 }), null);

    const empty_obj = document_model.build_document_model(['{"a": {}, "b": []}'], [0]);
    assertEquals(empty_obj.is_single_root, true);
    assertArraysAreEqual(empty_obj.get_active_path_node_at_position({ line: 0, character: 7 }).toArray(), ['a']);
    assertArraysAreEqual(empty_obj.get_active_path_node_at_position({ line: 0, character: 16 }).toArray(), ['b']);

    // Top-level scalar produces no container roots
    const scalar_model = document_model.build_document_model(['42'], [0]);
    assertEquals(scalar_model.is_single_root, false);
    assertEquals(scalar_model.root_count, 0);

    // Syntax errors delegated from json_parse.parse_json_objects
    assertThrows(() => document_model.build_document_model(['{"a": [1, 2}}'], [0]), 'mismatched close', JsonSyntaxError);
    assertThrows(() => document_model.build_document_model(['{"a": 1,}'], [0]), 'trailing comma', JsonSyntaxError);
});

// AI-GENERATED UNIT TEST
test('document_model handles escaped keys and multi-line row start tracking', () => {
    const lines = [
        '{',
        '  "a\\"b": [',
        '    [',
        '      "x",',
        '      "y"',
        '    ]',
        '  ]',
        '}'
    ];
    const model = document_model.build_document_model(lines, lines.map((_, idx) => idx));
    assertEquals(model.is_single_root, true);

    // Querying mid-row reports the exact start position of the enclosing row container
    const mid_row = model.get_active_path_node_at_position({ line: 4, character: 6 });
    assert(mid_row !== null);
    assertArraysAreEqual(mid_row.toArray(), ['a"b', 0]);
    assertEquals(mid_row.start.line, 2);
    assertEquals(mid_row.start.character, 4);
    assertEquals(model.get_active_path_node_at_position({ line: 0, character: 0 }).depth, 0);
});

// AI-GENERATED UNIT TEST
test('document_model exact-position get_object_start_event_index_at_position lookup', () => {
    const lines = [
        '{',
        '  "rows": [',
        '    ["Alice", 34]',
        '  ]',
        '}'
    ];
    const model = document_model.build_document_model(lines, lines.map((_, idx) => idx));

    // Exact 'start' event positions
    assertEquals(model.get_object_start_event_index_at_position({ line: 0, character: 0 }), 0);
    assertEquals(model.get_object_start_event_index_at_position({ line: 2, character: 4 }), 2);
    // Exclusive 'end' event positions are not stored in the start-event map
    assertEquals(model.get_object_start_event_index_at_position({ line: 2, character: 17 }), null);
    // Interior position has no exact start event (while covering lookup finds row 0)
    assertEquals(model.get_object_start_event_index_at_position({ line: 2, character: 8 }), null);
    assertEquals(model.get_event_index_covering_position({ line: 2, character: 8 }), 2);

    // Adjacent stream objects where exclusive end of object 0 equals start of object 1
    const adjacent_model = document_model.build_document_model(['{"a":1}{"b":2}'], [0]);
    const boundary_idx = adjacent_model.get_object_start_event_index_at_position({ line: 0, character: 7 });
    assertEquals(boundary_idx, 2);
    assertEquals(adjacent_model.reverse_events[boundary_idx].event_type, 'start');
    assertEquals(adjacent_model.reverse_events[boundary_idx].path_node.root_index, 1);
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
