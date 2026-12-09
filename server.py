"""双件澄清页 —— 本地演示服务器（纯 Python 标准库）。

只负责静态托管 dist/ 与健康检查，不含任何业务状态：
- 静态资源全部 Cache-Control: no-store，保证替换/重拍版测试不被浏览器缓存干扰；
- 显式声明 .js（ES Module）、.json、.html 的 MIME；
- GET /healthz 返回就绪 JSON，供容器健康检查与核验脚本轮询。

用法：
    python server.py [dist目录] [--host 127.0.0.1] [--port 8080]
    python server.py --dist /app/dist --host 0.0.0.0 --port 8080   # Dockerfile 形式
    python lab.py [dist目录]          # 题目附件约定的复现入口（随机端口）
"""

from __future__ import annotations

import argparse
import json
import sys
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread
from urllib.parse import urlsplit


def build_handler(root: Path):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=str(root))

        def log_message(self, *args):
            pass

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def guess_type(self, name: str) -> str:
            # ES Module 必须用 JavaScript MIME，否则浏览器拒绝执行
            if name.endswith(".js"):
                return "text/javascript; charset=utf-8"
            if name.endswith(".json"):
                return "application/json; charset=utf-8"
            if name.endswith(".html"):
                return "text/html; charset=utf-8"
            return super().guess_type(name)

        def do_GET(self):
            if urlsplit(self.path).path == "/healthz":
                body = json.dumps(
                    {"ok": True, "service": "clarify-179-1", "root": str(root)},
                    ensure_ascii=False,
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
                return
            super().do_GET()

    return Handler


@contextmanager
def hosting(root: Path):
    """与附件 lab.py 同名同义的上下文：随机端口启动，yield 基础 URL。"""
    server = ThreadingHTTPServer(("127.0.0.1", 0), build_handler(root))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        thread.join()


def run(host: str, port: int, root: Path) -> int:
    server = ThreadingHTTPServer((host, port), build_handler(root))
    actual_port = server.server_address[1]
    url = f"http://{host if host != '0.0.0.0' else '127.0.0.1'}:{actual_port}"
    print(f"SERVER_READY {url}", flush=True)
    print(f"dist root: {root}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()
    return 0


def parse_args(argv: list[str]):
    parser = argparse.ArgumentParser(description="双件澄清页静态演示服务器")
    parser.add_argument("dist_pos", nargs="?", default=None, metavar="dist",
                        help="静态 dist 目录（位置参数，默认 ./dist）")
    parser.add_argument("--dist", dest="dist_opt", default=None,
                        help="静态 dist 目录（等价位置参数，Dockerfile 使用此形式）")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址（Docker 用 0.0.0.0）")
    parser.add_argument("--port", type=int, default=8080, help="监听端口（默认 8080；0 = 随机端口）")
    args = parser.parse_args(argv)
    args.dist = args.dist_opt or args.dist_pos or "dist"
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    root = Path(args.dist).resolve()
    if not (root / "index.html").exists():
        print(f"[server] 找不到 {root / 'index.html'}，请先运行 python build.py", file=sys.stderr)
        return 2
    return run(args.host, args.port, root)


if __name__ == "__main__":
    raise SystemExit(main())
