"""Local static preview server for docs/ with no-store caching on JSON data."""

from __future__ import annotations

import argparse
import functools
import http.server
from pathlib import Path

DOCS_DIR = Path(__file__).resolve().parent.parent / "docs"


class DailyHubRequestHandler(http.server.SimpleHTTPRequestHandler):
    """Serve docs/ static assets while disabling cache for dynamic JSON snapshots."""

    def end_headers(self) -> None:
        if self.path.split("?", 1)[0].startswith("/data/"):
            self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()


def run_server(host: str = "127.0.0.1", port: int = 8000) -> None:
    """Start blocking HTTP server for local preview."""
    handler = functools.partial(DailyHubRequestHandler, directory=str(DOCS_DIR))
    with http.server.ThreadingHTTPServer((host, port), handler) as httpd:
        print(f"个人每日入口本地预览已启动: http://{host}:{port}")
        print("按 Ctrl+C 停止服务")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n已停止预览服务器。")


def main() -> None:
    parser = argparse.ArgumentParser(description="Preview the Personal Daily Hub static site.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    run_server(host=args.host, port=args.port)


if __name__ == "__main__":
    main()
