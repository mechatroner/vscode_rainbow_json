const json_parse = require('./json_parse');

const EVENT_START = 'start';
const EVENT_END = 'end';


// Compares two { line, character } positions; returns < 0 if a < b, 0 if equal, > 0 if a > b.
function compare_positions(a, b) {
    if (a.line !== b.line) {
        return a.line - b.line;
    }
    return a.character - b.character;
}


function make_position_key(position) {
    return `${position.line}:${position.character}`;
}


class PathNode {
    // Immutable parent-linked path node identifying a JSON container from its top-level root.
    // * parent:     PathNode|null
    // * segment:    string|number|null  (unquoted key string, integer array index, or null for root)
    // * node_type:  'OBJECT'|'ARRAY'
    // * depth:      number              (0 for a top-level root container)
    // * root_index: number              (0-based index among top-level JSON records/roots)
    // * start:      { line, character } (inclusive position of the opening '{' or '[')
    constructor(parent, segment, node_type, depth, root_index, start) {
        this.parent = parent;
        this.segment = segment;
        this.node_type = node_type;
        this.depth = depth;
        this.root_index = root_index;
        this.start = start;
    }

    // Returns the unquoted path parts from root to this container (e.g. ['data', 0]).
    toArray() {
        let parts = [];
        let cur = this;
        while (cur !== null && cur.segment !== null) {
            parts.push(cur.segment);
            cur = cur.parent;
        }
        parts.reverse();
        return parts;
    }
}


class ModelEvent {
    // Boundary event for the reverse lookup index.
    // * position:   { line, character }  (inclusive for 'start'; exclusive end_col + 1 for 'end')
    // * event_type: 'start'|'end'
    // * path_node:  PathNode|null        (active container AFTER this event takes effect; null outside root)
    constructor(position, event_type, path_node) {
        this.position = position;
        this.event_type = event_type;
        this.path_node = path_node;
    }
}


class DocumentModel {
    // Reverse sorted boundary-event index for container nodes in a parsed JSON document.
    // Event positions use inclusive start and exclusive end (closing col + 1).
    // TODO: add forward map (path -> range) for wipeout range lookup if needed.
    constructor(reverse_events, is_single_root, root_count) {
        this.reverse_events = reverse_events;
        this.is_single_root = is_single_root;
        this.root_count = root_count;
        // Maps exact container opening positions to their EVENT_START index in reverse_events.
        // Only start events are stored (each opening '{'/'[' position is unique, avoiding
        // collisions with an adjacent container's exclusive 'end' in e.g. '{"a":1}{"b":2}').
        this.object_start_event_index_by_position = new Map();
        for (let i = 0; i < reverse_events.length; i++) {
            if (reverse_events[i].event_type === EVENT_START) {
                this.object_start_event_index_by_position.set(make_position_key(reverse_events[i].position), i);
            }
        }
    }

    // Binary searches reverse_events for the last event with event.position <= position; returns -1 if none.
    get_event_index_covering_position(position) {
        let events = this.reverse_events;
        let low = 0;
        let high = events.length - 1;
        let result = -1;
        while (low <= high) {
            let mid = (low + high) >> 1;
            if (compare_positions(events[mid].position, position) <= 0) {
                result = mid;
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }
        return result;
    }

    // Exact-position lookup for a container opening ('start') event; returns the event index or null if not found.
    get_object_start_event_index_at_position(position) {
        let idx = this.object_start_event_index_by_position.get(make_position_key(position));
        return idx !== undefined ? idx : null;
    }

    // FIXME consider if we need this method, remove if not.
    // Reverse lookup: returns the active PathNode enclosing position, or null if outside any container.
    get_active_path_node_at_position(position) {
        let idx = this.get_event_index_covering_position(position);
        if (idx === -1) {
            return null;
        }
        return this.reverse_events[idx].path_node;
    }
}


function collect_container_events(node, parent_path_node, root_index, events) {
    if (node.node_type === json_parse.SCALAR_NODE_TYPE) {
        return;
    }
    let segment = null;
    let depth = 0;
    // Root containers stay at depth 0 with segment = null; nested containers record
    // either their object property name or their enclosing array index.
    if (parent_path_node !== null) {
        depth = parent_path_node.depth + 1;
        if (node.parent_key !== null) {
            // json_parse stores parent_key as the raw JSON string token (including quotes
            // and escape sequences, e.g. '"a\\"b"'); JSON.parse unquotes/unescapes it to
            // match unquoted path segments used elsewhere (e.g. rainbow_utils.find_node_by_path).
            segment = JSON.parse(node.parent_key);
        } else {
            segment = node.parent_array_index;
        }
    }
    let start_pos = { line: node.start_position.line, character: node.start_position.character };
    let end_pos = { line: node.end_position.line, character: node.end_position.character + 1 };
    let path_node = new PathNode(parent_path_node, segment, node.node_type, depth, root_index, start_pos);

    events.push(new ModelEvent(start_pos, EVENT_START, path_node));
    for (let i = 0; i < node.children.length; i++) {
        collect_container_events(node.children[i], path_node, root_index, events);
    }
    events.push(new ModelEvent(end_pos, EVENT_END, parent_path_node));
}


// Builds a lightweight container-only DocumentModel using json_parse.parse_json_objects().
// * lines:     string[]
// * line_nums: number[]
// * returns:   DocumentModel
function build_document_model(lines, line_nums) {
    let full_objects = json_parse.parse_json_objects(lines, line_nums);
    let reverse_events = [];
    for (let root_index = 0; root_index < full_objects.length; root_index++) {
        collect_container_events(full_objects[root_index], null, root_index, reverse_events);
    }
    let is_single_root = (full_objects.length === 1);
    return new DocumentModel(reverse_events, is_single_root, full_objects.length);
}


module.exports = {
    DocumentModel,
    PathNode,
    ModelEvent,
    compare_positions,
    build_document_model
};
