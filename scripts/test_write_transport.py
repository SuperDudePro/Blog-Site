"""Deterministic guard for the known retired write transports.
Native Redis, PostgreSQL and Google APIs retain their own authorization and
tests. A new raw transport requires a deliberate reviewed exception here.
This is a source-pattern gate, not proof of every possible runtime write.
"""
import pathlib
import re
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
# Existing Contents API uses are GET/read-only; no per-file PUT is authorized.
CONTENTS_READERS = {"publisher/lib/postLedger.mjs", "publisher/api/publish/finish.mjs"}
FIRESTORE_READERS = set()
EXTENSIONS = {".js", ".mjs", ".cjs", ".ts", ".tsx", ".py", ".sh", ".ps1", ".gs", ".yml", ".yaml"}
CONTENTS = re.compile(r"/contents/|/contents\?")
LEGACY = re.compile(r"run-(?:finance-(?:change|reconcile)|domain-change)-build\.mjs|github_update_file\b")
PUT = re.compile(r"""(?i)(?:method\s*[:=]\s*["']PUT["']|--method\s+PUT\b|-X\s+PUT\b)""")

def findings(path, source):
    parts = pathlib.PurePosixPath(path).parts
    name = parts[-1]
    if (pathlib.PurePosixPath(path).suffix not in EXTENSIONS
            or any(part in {"test", "tests", "fixtures", "__tests__", "99_Archives", "node_modules"} for part in parts)
            or name.startswith("test_") or ".test." in name or ".spec." in name):
        return []
    result = []
    if LEGACY.search(source):
        result.append("legacy write transport")
    if "firestore.googleapis.com" in source and path not in FIRESTORE_READERS:
        result.append("unreviewed raw Firestore access")
    if CONTENTS.search(source):
        if path not in CONTENTS_READERS:
            result.append("unreviewed GitHub Contents access")
        elif PUT.search(source):
            result.append("GitHub Contents per-file PUT is prohibited")
    return result

class WriteTransportGuard(unittest.TestCase):
    def test_tracked_source(self):
        paths = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0")
        self.assertGreater(len(paths), 1, "gate needs a tracked checkout")
        errors = []
        for path in filter(None, paths):
            if pathlib.PurePosixPath(path).suffix not in EXTENSIONS:
                continue
            source = (ROOT / path).read_text(encoding="utf-8", errors="replace")
            errors.extend(f"{path}: {item}" for item in findings(path, source))
        self.assertEqual(errors, [], "Use the reviewed direct route or explicitly audit a new exception and its tests.")

    def test_rejects_regressions(self):
        self.assertTrue(findings("api/new.mjs", "https://firestore.googleapis.com/v1"))
        self.assertTrue(findings("api/new.mjs", "run-finance-change-build.mjs"))
        self.assertTrue(findings("api/new.mjs", "github_update_file"))
        self.assertTrue(findings("api/new.mjs", "'/contents/'"))
        for path in CONTENTS_READERS:
            self.assertEqual(findings(path, "read('/contents/'+name)"), [])
            self.assertTrue(findings(path, "request('/contents/'+name, {method:'PUT'})"))
        self.assertFalse(findings("api/native.mjs", "await fetch(redisUrl, {method:'POST'})"))

if __name__ == "__main__":
    unittest.main()
