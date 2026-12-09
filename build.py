"""构建脚本：从 src/ 重建可部署的 dist/。

与题目附件复现入口保持同一用法：

    python build.py

行为：
1. 将 src/ 全量同步到 dist/（index.html、app.js、geometry.js、四张原图）；
2. 计算每个文件的 sha256 与字节数，写入 dist/manifest.json，
   页面加载原图时会用该清单做完整性校验，防止“重拍标注串图”；
3. 纯标准库实现，无第三方依赖。
"""

from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
DIST = ROOT / "dist"


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def build() -> dict:
    if not SRC.is_dir():
        raise SystemExit(f"源码目录不存在：{SRC}")
    DIST.mkdir(parents=True, exist_ok=True)

    # 全量同步：先清空 dist，避免旧构建残留文件混入
    for child in DIST.iterdir():
        if child.is_dir():
            shutil.rmtree(child)
        else:
            child.unlink()
    shutil.copytree(SRC, DIST, dirs_exist_ok=True)

    files = {}
    for path in sorted(DIST.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(DIST).as_posix()
        files[rel] = {
            "sha256": sha256_of(path),
            "bytes": path.stat().st_size,
        }

    manifest = {
        "schema": "clarify-179-1/manifest/v1",
        "hashes": {name: meta["sha256"] for name, meta in files.items()},
        "files": files,
        "photos": {
            "photo-A-1.png": {"item": "A", "version": 1, "label": "甲件 · 原片 v1"},
            "photo-A-2.png": {"item": "A", "version": 2, "label": "甲件 · 重拍版 v2"},
            "photo-B-1.png": {"item": "B", "version": 1, "label": "乙件 · 原片 v1"},
            "photo-B-2.png": {"item": "B", "version": 2, "label": "乙件 · 重拍版 v2"},
        },
    }
    (DIST / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return manifest


if __name__ == "__main__":
    result = build()
    print(f"build ok: {len(result['files'])} files -> {DIST}")
    for name, meta in result["files"].items():
        print(f"  {name:24s} {meta['bytes']:>8d} B  {meta['sha256'][:16]}…")
