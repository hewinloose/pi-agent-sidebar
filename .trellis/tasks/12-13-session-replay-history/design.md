# Design

Keep session mutations serialized in PiViewProvider. A named switch requires the expected resolved path. Share cancellation parsing across both switch paths. Read the selected user entry's image blocks from the validated document in sessionHistory before writing, and replay with the existing prompt RPC.

Rank files by modification time with active-file priority, then sort validated summaries by message activity. Keep a bounded in-memory display cache keyed by file metadata and workspace, separate from mutation checks. Protect asynchronous list publication with a request sequence and workspace/session identity. No file format or protocol migration; each change can be reverted with its tests.
