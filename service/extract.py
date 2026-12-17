import os
from pathlib import Path
import shutil
import sys
import zipfile

target = Path(sys.argv[2]).resolve()
if target.exists():
    raise ValueError("Import folder already exists")
with zipfile.ZipFile(sys.argv[1]) as archive:
    total = 0
    for entry in archive.infolist():
        full = (target / entry.filename).resolve()
        if not full.is_relative_to(target):
            raise ValueError("Unsafe archive path")
        if (entry.external_attr >> 16) & 0o170000 == 0o120000:
            raise ValueError("Archive symlinks are unsupported")
        total += entry.file_size
        if total > 1024 * 1024 * 1024:
            raise ValueError("Archive is too large")
    target.mkdir()
    try:
        for entry in archive.infolist():
            full = (target / entry.filename).resolve()
            if entry.is_dir():
                full.mkdir(parents=True, exist_ok=True)
            else:
                full.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(entry) as source, full.open("xb") as output:
                    shutil.copyfileobj(source, output)
    except Exception:
        shutil.rmtree(target)
        raise
