"""复现入口（与题目附件 fixture.zip 中的 lab.py 用法一致）。

运行：
    python lab.py dist
启动静态服务器并打印一个 http://127.0.0.1:<随机端口> 地址，保持进程运行，
浏览器打开该地址即可；甲件 /?item=A，乙件 /?item=B。
"""

from pathlib import Path
from threading import Event
import sys

from server import hosting


if __name__ == "__main__":
    root = Path(sys.argv[1] if len(sys.argv) > 1 else "dist").resolve()
    if not (root / "index.html").exists():
        raise SystemExit(f"找不到 {root / 'index.html'}，请先运行 python build.py")
    with hosting(root) as url:
        print(url, flush=True)
        Event().wait()
