#!/usr/bin/env python3
"""Minimal OpenAI-compatible mock endpoint for the Harness spike.

Serves POST {base}/v1/chat/completions (and a token GET /v1/models) with an
OpenAI-style `text/event-stream` SSE body, so the DeepSeek adapter's streaming
path is exercised end to end.

Behavior (env-driven, read once per request):
  MOCK_TOOL=<name>  When set, the first conversation request (no prior `tool`
                    message) returns a single tool_call to that tool; the
                    follow-up request (a `tool` message is present) returns a
                    final assistant text that echoes the tool result.
                    When unset, every request returns a plain final text.

Run:  python3 mock_openai_server.py [port]
"""
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8787
BASE = "/v1"


def sse(obj: dict) -> bytes:
    return (b"data: " + json.dumps(obj).encode("utf-8") + b"\n\n")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # quiet
        pass

    def _json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.rstrip("/").endswith("/models"):
            self._json(200, {"object": "list", "data": [
                {"id": "mock-model", "object": "model", "owned_by": "mock"}]})
            return
        self._json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length) if length else b""
        req = json.loads(body.decode("utf-8") or "{}")
        messages = req.get("messages", [])
        model = req.get("model", "mock-model")
        use_tool = bool(os.environ.get("MOCK_TOOL"))
        has_tool_result = any(m.get("role") == "tool" for m in messages)

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

        def chunk(delta, finish=None):
            payload = {
                "id": "chatcmpl-mock", "object": "chat.completion.chunk",
                "created": int(time.time()), "model": model,
                "choices": [{"index": 0, "delta": delta,
                             "finish_reason": finish}],
            }
            try:
                self.wfile.write(sse(payload))
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                raise SystemExit(0)

        if use_tool and not has_tool_result:
            tool = os.environ.get("MOCK_TOOL")
            targs = os.environ.get("MOCK_TOOL_ARGS", '{"path": "."}')
            chunk({"role": "assistant", "content": None,
                   "tool_calls": [{
                       "index": 0, "id": "call_mock_1", "type": "function",
                       "function": {"name": tool, "arguments": targs}}]})
            chunk({}, finish="tool_calls")
        else:
            # Assistant text; echo any tool result when present for verification.
            final = "Hello from the mock endpoint."
            if has_tool_result:
                tr = messages[-1].get("content", "")
                final = f"MOCK_FINAL(with tool result): {tr}"
            for i, word in enumerate(final.split(" ")):
                chunk({"content": ("" if i == 0 else " ") + word})
                time.sleep(0.05)
            chunk({}, finish="stop")
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()
        self.wfile.close()


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"mock OpenAI endpoint listening on http://127.0.0.1:{PORT}{BASE}",
          flush=True)
    server.serve_forever()