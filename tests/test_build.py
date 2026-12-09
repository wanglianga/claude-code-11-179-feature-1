"""构建完整性与素材一致性测试（stdlib unittest，无第三方依赖）。

运行：
    /opt/python-3.12/bin/python3 -m unittest discover -s tests -v
或：
    python tests/test_build.py
"""

from __future__ import annotations

import hashlib
import json
import struct
import subprocess
import sys
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import build  # noqa: E402

# 题目附件 版本索引.json 中固定的原图 sha256（复现基线，禁止漂移）
FIXTURE_PHOTO_HASHES = {
    "photo-A-1.png": "639cb645e2b96de9ef8378842d60a862b22b513b5603064b862204b8cc0e1b03",
    "photo-A-2.png": "8a8d6deae077417064ec34f51f9329879b62364dfee393e3c0a590dd914d8405",
    "photo-B-1.png": "281be234c22ff05bc33953102c3676e6fb9bcb37d57301ae8a7c44634e964b2e",
    "photo-B-2.png": "8a8d6deae077417064ec34f51f9329879b62364dfee393e3c0a590dd914d8405",
}


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def png_size(path: Path) -> tuple[int, int]:
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"{path} 不是合法 PNG"
    width, height = struct.unpack(">II", data[16:24])
    return width, height


class BuildTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = build.build()
        cls.dist = ROOT / "dist"

    def test_dist_contains_all_source_files(self):
        for name in [
            "index.html", "app.js", "geometry.js", "manifest.json",
            *FIXTURE_PHOTO_HASHES,
        ]:
            self.assertTrue((self.dist / name).is_file(), f"dist 缺少 {name}")

    def test_photo_bytes_match_fixture_baseline(self):
        for name, expected in FIXTURE_PHOTO_HASHES.items():
            self.assertEqual(sha256_of(ROOT / "src" / name), expected,
                             f"src/{name} 与附件基线不一致")
            self.assertEqual(sha256_of(self.dist / name), expected,
                             f"dist/{name} 构建后哈希漂移")

    def test_manifest_hashes_match_actual_files(self):
        for name, expected in self.manifest["hashes"].items():
            self.assertEqual(sha256_of(self.dist / name), expected,
                             f"manifest 中 {name} 的哈希与实际文件不符")

    def test_photos_are_240x120(self):
        for name in FIXTURE_PHOTO_HASHES:
            self.assertEqual(png_size(self.dist / name), (240, 120))

    def test_retake_photo_collision_is_known_synthetic_marker(self):
        # A-2 与 B-2 字节相同是附件给出的合成标志：应用必须靠“件+版次+哈希”隔离，
        # 而不是假设重拍图像素必然不同。该测试锁定这一事实，防止误改素材。
        self.assertEqual(
            sha256_of(self.dist / "photo-A-2.png"),
            sha256_of(self.dist / "photo-B-2.png"),
        )

    def test_rebuild_is_deterministic(self):
        first = json.loads((self.dist / "manifest.json").read_text(encoding="utf-8"))
        build.build()
        second = json.loads((self.dist / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(first["hashes"], second["hashes"])

    def test_es_module_uses_relative_paths_for_offline_use(self):
        app_js = (self.dist / "app.js").read_text(encoding="utf-8")
        self.assertIn("from './geometry.js'", app_js)
        # 不得出现绝对 URL 路径（旧实现用 /app.js、/photo-*.png，file:// 下会失败）
        self.assertNotIn('src="/app.js"', (self.dist / "index.html").read_text(encoding="utf-8"))
        self.assertNotIn('fetch("/', app_js)
        self.assertIn("fetch('./manifest.json'", app_js)

    def test_pngs_are_valid_decodable_images(self):
        # 用 zlib 验证 IDAT 可完整解压，防止内嵌到离线证据后无法渲染
        for name in FIXTURE_PHOTO_HASHES:
            data = (self.dist / name).read_bytes()
            pos, idat = 8, b""
            while pos < len(data):
                length = struct.unpack(">I", data[pos:pos + 4])[0]
                kind = data[pos + 4:pos + 8]
                if kind == b"IDAT":
                    idat += data[pos + 8:pos + 8 + length]
                pos += 12 + length
            self.assertTrue(idat, f"{name} 缺少 IDAT")
            zlib.decompress(idat)  # 解压失败会抛异常

    def test_build_cli_runs(self):
        proc = subprocess.run(
            [sys.executable, str(ROOT / "build.py")],
            cwd=ROOT, capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("build ok", proc.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
