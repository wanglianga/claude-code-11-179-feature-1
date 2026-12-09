"""复现入口（与附件 /task-input/fixture.zip 中的 lab.py 用法一致）。

解压/部署后运行：
    python lab.py dist
会启动演示服务器并打印一个 http://127.0.0.1:<随机端口> 地址，
保持进程运行，浏览器打开该地址即可。

修复版的全部服务端能力在 server.py / domain.py 中；本文件仅保留
题目附件约定的启动方式与阻塞行为。
"""

from pathlib import Path
from threading import Event
import sys

from server import hosting


if __name__ == "__main__":
    root = Path(sys.argv[1] if len(sys.argv) > 1 else "dist").resolve()
    with hosting(root) as url:
        print(url, flush=True)
        Event().wait()
