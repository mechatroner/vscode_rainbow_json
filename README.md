# Rainbow JSON

## Main Features
* Auto-detects JSON datasets in `.json`, `.jsonl`, and plain text files and highlights repeating keys in distinct colors for better readability.
* Query, filter, and transform JSON data using a built-in SQL-like language ([RBQL](https://github.com/mechatroner/RBQL)) with JavaScript or Python expressions.
* Manually pick any nested JSON array or object as the dataset root, or toggle highlighting for individual keys.

![screenshot](https://i.imgur.com/GfcCGhw.png)

## Usage

Rainbow JSON replaces the default JSON syntax highlighting with color coding for repeated keys.  
Most commands are available through the editor context menu: `[Right click]` -> `Rainbow JSON`:
* **Toggle Key Highlight** — manually add or remove highlighting for the key under the cursor.
* **Use as Dataset Root** — select the JSON array or object under the cursor to highlight its most frequent keys and set it as the default dataset for RBQL.
* **Disable Highlighting** / **Enable Highlighting** — switch back to the built-in JSON highlighting or re-enable Rainbow JSON.

#### Dataset autodetection
Rainbow JSON works on `.json`, `.jsonl`, and plain text files containing JSON or JSON Lines.  
To avoid highlighting non-dataset files such as configs, auto-highlighting only activates when a dataset is detected (at least 2 keys occurring at least 2 times each, and for single-object JSON files, a dataset accounting for more than 50% of entries).  
Auto-highlighting thresholds can be adjusted in the extension settings.

## SQL-like "RBQL" query language

Rainbow JSON includes an interactive RBQL Console to run SQL-like queries against JSON arrays, JSON Lines streams, nested datasets, and key-value objects.

Example:
```sql
SELECT a.customer, a.total WHERE a.status == 'shipped' ORDER BY a.total DESC LIMIT 20
```

Click the **Query** button in the status bar (shown for files with a detected or selected dataset) or run the `Rainbow JSON: RBQL Query for JSON` command to open the RBQL Console.  
Queries support both **JavaScript** (out of the box) and **Python** (requires Python 3 installed) backends.

[Full RBQL Documentation](https://github.com/mechatroner/RBQL)
