import base64
import json
import sys

import pymupdf

with pymupdf.open(sys.argv[1]) as document:
    result = {"pages": len(document)}
    if len(sys.argv) == 2:
        result["sizes"] = [[p.rect.width, p.rect.height] for p in document]
    if len(sys.argv) > 2:
        page = document[int(sys.argv[2])]
        scale = min(2, 1200 / page.rect.width)
        image = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
        result["image"] = base64.b64encode(image.tobytes("png")).decode("ascii")
    print(json.dumps(result))
