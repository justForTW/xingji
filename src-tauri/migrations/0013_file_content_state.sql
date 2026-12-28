-- Record which file revision is represented in the existing FTS table.
CREATE TABLE file_content_state (
    file_id INTEGER PRIMARY KEY REFERENCES physical_file(id) ON DELETE CASCADE,
    indexed_hash TEXT,
    incomplete INTEGER NOT NULL
);
