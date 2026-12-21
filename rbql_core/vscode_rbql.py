#!/usr/bin/env python

import sys
import argparse
import json
import base64

import rbql


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('query', help='Base64-encoded RBQL query string')
    parser.add_argument('output_table_path', metavar='FILE', help='Output file path')
    parser.add_argument('--input_path', metavar='FILE', default=None, help='Input file path (reads stdin if omitted)')
    parser.add_argument('--unwrap_input', action='store_true', help='Unwrap root JSON array')
    parser.add_argument('--wrap_output', action='store_true', help='Wrap output records in JSON array')
    parser.add_argument('--pretty_indent', type=int, default=None, help='Pretty-print indentation spaces')
    parser.add_argument('--nested_table_path_parts', default=None, help='Base64-encoded JSON array of nested path parts')
    args = parser.parse_args()

    query = base64.standard_b64decode(args.query).decode('utf-8')
    input_path = args.input_path
    output_path = args.output_table_path
    unwrap_array = args.unwrap_input
    wrap_into_array = args.wrap_output
    pretty_indent = args.pretty_indent
    nested_table_path_parts = None
    if args.nested_table_path_parts is not None:
        nested_table_path_parts = json.loads(base64.standard_b64decode(args.nested_table_path_parts).decode('utf-8'))

    try:
        warnings = []
        rbql.query_json(
            query,
            input_path,
            output_path,
            warnings,
            unwrap_array=unwrap_array,
            wrap_into_array=wrap_into_array,
            pretty_indent=pretty_indent,
            user_init_code='',
            nested_table_path_parts=nested_table_path_parts
        )
        sys.stdout.write(json.dumps({'warnings': warnings}))
    except Exception as e:
        error_type, error_msg = rbql.exception_to_error_info(e)
        sys.stdout.write(json.dumps({'error_type': error_type, 'error_msg': error_msg}))


if __name__ == '__main__':
    main()
