"""街区派送网页 —— 本地演示服务器（修复版）。

在题目附件 lab.py 的基础上做**超集**实现，完整保留复现实验依赖的协议与节拍：
- GET  /lookup?kind=old|new|huai|unknown|reused
       old 延迟 200ms，其余 20ms；返回裸 JSON 字符串（"E1"/"H1"/"待核"/"E2"）。
- GET  /journal                返回 /sync 收到的台账。
- POST /sync                   签收/待核上报；首次且超过 2 行时只确认前 2 个 id
       （与附件 lab.py 的模拟“部分确认”行为一致）。
- 静态资源：/map-*.json 延迟 450ms；/plate-A.png 560ms、/plate-B.png 50ms；
       /detail-A* 与 /east.png 240ms；其余静态文件直接返回，全部 no-store。

新增（不破坏旧协议）：
- GET /healthz
- GET /api/catalog       站点公开入口指引目录
- GET /api/orders        五个试件（含签发日期）
- GET /api/resolve?kind= 按签发日期归属的完整判定
- GET /api/plate-audit   签收后换牌复查（只读比对，不改写台账）

用法：
    python server.py [dist目录] [--host 127.0.0.1] [--port 8080]
    python server.py --dist /app/dist --host 0.0.0.0 --port 8080   # Dockerfile 形式
    python lab.py [dist目录]          # 与附件复现入口一致：随机端口并打印地址
"""

from __future__ import annotations

import json
import sys
import threading
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Lock, Thread
from time import sleep, time
from urllib.parse import parse_qs, urlsplit

import domain


def _build_handler(root: Path, journal: dict, lock: Lock, sync_state: dict):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=str(root))

        def log_message(self, *args):
            pass

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        # -- helpers -------------------------------------------------------
        def reply_json(self, result, status: int = 200):
            body = json.dumps(result, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def _sleep_for_path(self, path: str) -> None:
            if path == "/plate-A.png":
                sleep(0.56)
            elif path == "/plate-B.png":
                sleep(0.05)
            elif path.startswith("/map-"):
                sleep(0.45)
            elif path.startswith("/detail-A") or path == "/east.png":
                sleep(0.24)

        # -- GET -----------------------------------------------------------
        def do_GET(self):
            endpoint = urlsplit(self.path)
            path = endpoint.path
            try:
                if path == "/lookup":
                    kind = parse_qs(endpoint.query)["kind"][0]
                    sleep(0.20 if kind == "old" else 0.02)
                    # 与附件 lab.py 完全一致：裸字符串编码
                    self.reply_json(domain.LEGACY_LOOKUP_CODES[kind])
                    return

                if path == "/journal":
                    with lock:
                        self.reply_json(list(journal.values()))
                    return

                if path == "/healthz":
                    self.reply_json({"ok": True, "service": "street-dispatch"})
                    return

                if path == "/api/catalog":
                    self.reply_json(domain.public_catalog())
                    return

                if path == "/api/orders":
                    self.reply_json(
                        [
                            {
                                "kind": o.kind,
                                "orderId": o.order_id,
                                "title": o.title,
                                "printedAddress": o.printed_address,
                                "issueDate": o.issue_date,
                                "scenario": o.scenario,
                                "note": o.note,
                            }
                            for o in domain.ORDERS
                        ]
                    )
                    return

                if path == "/api/resolve":
                    kind = parse_qs(endpoint.query)["kind"][0]
                    # 与 /lookup 相同的到达节拍，保证时序测量口径一致
                    sleep(0.20 if kind == "old" else 0.02)
                    self.reply_json(domain.resolve_kind(kind))
                    return

                if path == "/api/plate-audit":
                    with lock:
                        rows = list(journal.values())
                    self.reply_json(domain.plate_audit(rows))
                    return

                # 静态资源（保留附件的人为延迟节拍）
                self._sleep_for_path(path)
                super().do_GET()
            except KeyError:
                self.reply_json({"error": "unknown kind"}, status=400)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            except Exception as exc:  # 演示服务器：把异常以 500 返回，便于排查
                try:
                    self.reply_json({"error": str(exc)}, status=500)
                except Exception:
                    pass

        # -- POST ----------------------------------------------------------
        def do_POST(self):
            if urlsplit(self.path).path != "/sync":
                self.send_error(404)
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                rows = json.loads(self.rfile.read(length) or b"[]")
                with lock:
                    sync_state["attempts"] += 1
                    attempts = sync_state["attempts"]
                    for row in rows:
                        # setdefault：同一单号重复上报保留首次台账（真实地点不可被改写）
                        journal.setdefault(row["id"], dict(row, booked=int(time() * 1000)))
                    acknowledged = rows[:2] if attempts == 1 and len(rows) > 2 else rows
                self.reply_json([row["id"] for row in acknowledged])
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            except Exception as exc:
                self.reply_json({"error": str(exc)}, status=400)

    return Handler


@contextmanager
def hosting(root: Path):
    """与附件 lab.py 同名同义的上下文：随机端口启动，yield 基础 URL。"""
    journal: dict = {}
    lock = Lock()
    sync_state = {"attempts": 0}
    handler = _build_handler(root, journal, lock, sync_state)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        thread.join()


def run(host: str, port: int, root: Path) -> int:
    journal: dict = {}
    lock = Lock()
    sync_state = {"attempts": 0}
    handler = _build_handler(root, journal, lock, sync_state)
    server = ThreadingHTTPServer((host, port), handler)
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


def _parse_args(argv: list[str]):
    import argparse

    parser = argparse.ArgumentParser(description="街区派送网页演示服务器")
    parser.add_argument("dist_pos", nargs="?", default=None, metavar="dist",
                        help="静态 dist 目录（位置参数，默认 ./dist）")
    parser.add_argument("--dist", dest="dist_opt", default=None,
                        help="静态 dist 目录（等价于位置参数，Dockerfile 使用此形式）")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址（Docker 用 0.0.0.0）")
    parser.add_argument("--port", type=int, default=8080, help="监听端口（默认 8080；0 = 随机端口）")
    args = parser.parse_args(argv)
    args.dist = args.dist_opt or args.dist_pos or "dist"
    return args


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(sys.argv[1:] if argv is None else argv)
    root = Path(args.dist).resolve()
    if not (root / "index.html").exists():
        print(f"[server] 找不到 {root / 'index.html'}，请确认 dist 目录参数", file=sys.stderr)
        return 2
    return run(args.host, args.port, root)


if __name__ == "__main__":
    raise SystemExit(main())
