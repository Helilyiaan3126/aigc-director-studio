"""Build, verify and install the portable Workbench project using stdlib ZIP."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import tempfile
from urllib.parse import parse_qs, urlsplit
import zipfile

ID = "zhiqing-demo"
ALLOWED = {"style_refs", "characters", "script", "outputs", "PROJECT.md",
           ".workbench/project.json", ".workbench/annotations.json", ".workbench/cards",
           ".workbench/canvases", ".workbench/canvas-history", ".workbench/frozen-blobs"}
PRIVATE = re.compile(r"(?<![A-Za-z])[A-Za-z]:[\\/]|(?:localhost|127\.0\.0\.1):17373|zhiqing-clean|autodl_pool\.py", re.I)


def clean(v):
    if isinstance(v, str):
        v = re.sub(r"http://(?:localhost|127\.0\.0\.1):17373/api/projects/zhiqing-clean/file\?", "/studio-api/projects/zhiqing-demo/file?", v)
        v = re.sub(r"(?i)[A-Za-z]:[\\/][^\\/\"']+[\\/]projects[\\/]zhiqing-clean[\\/]", "", v)
        return v.replace("zhiqing-clean", ID).replace("\\", "/") if "\\" in v and v.startswith((".workbench", "outputs")) else v.replace("zhiqing-clean", ID)
    if isinstance(v, list):
        return [clean(x) for x in v]
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items() if k not in ("error", "rawLog", "stdout_tail")}
    return v


def references(v, key=""):
    if isinstance(v, dict):
        for k, x in v.items():
            yield from references(x, k)
    elif isinstance(v, list):
        for x in v:
            yield from references(x, key)
    elif isinstance(v, str):
        if "relPath=" in v:
            yield from parse_qs(urlsplit(v).query).get("relPath", [])
        elif key.lower().endswith("relpath") or key == "source_path":
            if v:
                yield v


def build(src, out):
    out.mkdir(exist_ok=True)
    report = dict(removedCandidates=0, successfulCandidates=0, verifiedReferences=0)
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        archive = Path(tmp) / "zhiqing-demo-v1.0.0.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
            for item in sorted(ALLOWED):
                base = src / item
                if not base.exists():
                    raise ValueError(item)
                for f in sorted(base.rglob("*")) if base.is_dir() else [base]:
                    if not f.is_file():
                        continue
                    rel = f.relative_to(src).as_posix()
                    name = ID + "/" + rel
                    if rel == "PROJECT.md":
                        doc = f.read_text(encoding="utf-8-sig")
                        doc = doc.replace("净室制作库（zhiqing-clean）", "示范工程")
                        summary = json.loads((src / ".workbench/project.json").read_bytes())["summary"]
                        doc = re.sub(r"本目录是.*?仅保留以下 3 样素材：", lambda _: summary, doc)
                        doc = re.sub(r"\s*/\s*`[A-Za-z]:\\[^`]+`", "", doc)
                        doc = re.sub(r"(?m)^- \*\*禁止回读\*\*：.*$", "- **参考范围**：使用本工程内的素材。", doc)
                        z.writestr(name, doc)
                        continue
                    if f.suffix != ".json":
                        z.write(f, name)
                        continue
                    d = json.loads(f.read_bytes())
                    if rel == ".workbench/project.json":
                        d.update(id=ID, title="《植青小屋》示范工程")
                    if rel == ".workbench/annotations.json":
                        d = dict(nextSeq=1, annotations=[])
                    if rel.startswith(".workbench/cards/"):
                        kept = [c for c in d["candidates"] if c["status"] == "completed"]
                        report["removedCandidates"] += len(d["candidates"]) - len(kept)
                        report["successfulCandidates"] += len(kept)
                        d["candidates"] = kept
                        if d.get("activeCandidateId") and all(c["id"] != d["activeCandidateId"] for c in kept):
                            d["activeCandidateId"] = max(kept, key=lambda c: c["completedAt"])["id"] if kept else None
                    z.writestr(name, json.dumps(clean(d), ensure_ascii=False, indent=2))
        with zipfile.ZipFile(archive) as z:
            if z.testzip():
                raise ValueError("ZIP CRC mismatch")
            names = set(z.namelist())
            for n in names:
                if n.endswith(".json"):
                    s = z.read(n).decode()
                    m = PRIVATE.search(s)
                    if m:
                        raise ValueError(f"{n}: residual {m.group()}")
                    for p in references(json.loads(s)):
                        if ID + "/" + p not in names:
                            raise ValueError(f"{n}: missing {p}")
                        report["verifiedReferences"] += 1
            report.update(files=len(names), styleReferences=sum("/style_refs/" in n and n.lower().endswith((".png", ".jpg", ".jpeg", ".webp")) for n in names),
                          videos=sum(n.endswith(".mp4") for n in names), missingReferences=0, privateMatches=0)
        if report["videos"] != 7 or report["styleReferences"] < 25:
            raise ValueError(report)
        with archive.open("rb") as f:
            digest = hashlib.sha256()
            for block in iter(lambda: f.read(1048576), b""):
                digest.update(block)
        report["sha256"] = digest.hexdigest()
        archive.replace(out / archive.name)
        (out / "zhiqing-demo-manifest.json").write_text(json.dumps(report, indent=2), encoding="utf8")
        print(json.dumps(report))


def install(archive, projects):
    target = projects / ID
    if os.path.lexists(target):
        return
    projects.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=projects) as tmp, zipfile.ZipFile(archive) as z:
        for i in z.infolist():
            parts = PurePosixPath(i.filename).parts
            if not parts or parts[0] != ID or any(
                p == ".." or "\\" in p or ":" in p or p.endswith((" ", ".")) for p in parts
            ) or stat.S_ISLNK(i.external_attr >> 16):
                raise ValueError("Invalid demo archive entry")
            z.extract(i, tmp)
        folder = Path(tmp) / ID
        if json.loads((folder / ".workbench/project.json").read_bytes())["id"] != ID:
            raise ValueError("Unexpected demo project ID")
        # Reserve destination exclusively before publishing to avoid overwriting existing directories.
        if os.name == "nt":
            try:
                folder.rename(target)
            except FileExistsError:
                return
        else:
            try:
                target.mkdir()
            except FileExistsError:
                return
            os.replace(folder, target)


if __name__ == "__main__":
    (build if sys.argv[1] == "build" else install)(Path(sys.argv[2]), Path(sys.argv[3]))

