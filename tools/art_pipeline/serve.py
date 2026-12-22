#!/usr/bin/env python3
"""
Tiny HTTP wrapper around coinduel_art_pipeline.py — stdlib only, no FastAPI.

Why this exists: n8n Cloud blocks the Execute Command node, so the pipeline
cannot run as a local subprocess there. This service exposes the exact same
logic over HTTP so the workflow can call it with an HTTP Request node instead.

    pip install pillow numpy
    python tools/art_pipeline/serve.py --port 8787 --token change-me

Request (POST /run, JSON):

    {
      "asset_id": "coin_gold_01",
      "layer_type": "coin_token",
      "theme": "classic",
      "need_cutout": true,
      "width": 1024, "height": 1024,
      "fill_min": 0.73, "fill_max": 0.83,
      "allow_edge_bleed": false,
      "punch_holes": false,
      "image_base64": "<raw base64, optional data: prefix>"
    }

Response: the pipeline report, plus `output_base64` on success:

    { "ok": true, "status": "Done", "error_reason": "", ...,
      "output_base64": "iVBORw0..." }

Auth: `Authorization: Bearer <token>` or `X-Coinduel-Secret: <token>`.
Bind to 127.0.0.1 unless you really know what you are doing.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import coinduel_art_pipeline as pipeline  # noqa: E402

MAX_BODY = 64 * 1024 * 1024  # 64 MB, generous for a 2048px PNG
TOKEN = ""
VERBOSE = False


def _log(*a) -> None:
    if VERBOSE:
        print("[serve]", *a, file=sys.stderr, flush=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "CoinDuelArtPipeline/1.0"

    def log_message(self, fmt, *args):  # quieter than the default
        _log(fmt % args)

    # ---------------------------------------------------------------- helpers
    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        if not TOKEN:
            return True
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer ") and auth[7:].strip() == TOKEN:
            return True
        return self.headers.get("X-Coinduel-Secret", "").strip() == TOKEN

    def do_GET(self):  # noqa: N802
        if self.path.rstrip("/") in ("/health", ""):
            self._send(200, {"ok": True, "service": "coinduel-art-pipeline"})
        else:
            self._send(404, {"ok": False, "error_reason": "not found"})

    def do_POST(self):  # noqa: N802
        if self.path.rstrip("/") != "/run":
            self._send(404, {"ok": False, "error_reason": "not found"})
            return
        if not self._authorized():
            self._send(401, {"ok": False, "status": "Invalid", "error_reason": "bad token"})
            return

        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            self._send(413, {"ok": False, "error_reason": f"body must be 1..{MAX_BODY} bytes"})
            return

        try:
            req = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            self._send(400, {"ok": False, "error_reason": f"bad JSON: {exc}"})
            return

        b64 = str(req.get("image_base64") or "")
        if b64.startswith("data:"):
            b64 = b64.split(",", 1)[-1]
        if not b64:
            self._send(400, {"ok": False, "status": "Invalid", "error_reason": "image_base64 is required"})
            return

        asset_id = str(req.get("asset_id") or "asset")
        safe = "".join(c for c in asset_id if c.isalnum() or c in "_-") or "asset"

        with tempfile.TemporaryDirectory(prefix="coinduel_art_") as tmpdir:
            tmp = Path(tmpdir)
            src, dst = tmp / f"{safe}.png", tmp / f"{safe}_out.png"
            try:
                src.write_bytes(base64.b64decode(b64, validate=False))
            except Exception as exc:  # noqa: BLE001
                self._send(400, {"ok": False, "status": "Invalid",
                                 "error_reason": f"image_base64 is not valid base64: {exc}"})
                return

            argv = [
                "--in", str(src),
                "--out", str(dst),
                "--asset-id", asset_id,
                "--layer-type", str(req.get("layer_type") or ""),
                "--theme", str(req.get("theme") or "classic"),
                # parse_bool, not bool(): JSON may carry "false" as a *string*,
                # and bool("false") is True - which would silently invert
                # need_cutout and every other flag.
                "--need-cutout", str(pipeline.parse_bool(req.get("need_cutout"), True)).lower(),
                "--punch-holes", str(pipeline.parse_bool(req.get("punch_holes"), False)).lower(),
                "--allow-edge-bleed",
                str(pipeline.parse_bool(req.get("allow_edge_bleed"), False)).lower(),
                "--width", str(int(req.get("width") or 0)),
                "--height", str(int(req.get("height") or 0)),
                "--fill-min", str(float(req.get("fill_min") or 0.0)),
                "--fill-max", str(float(req.get("fill_max") if req.get("fill_max") is not None else 1.0)),
            ]
            if req.get("bevel") is not None:
                argv += ["--bevel", str(float(req["bevel"]))]
            if req.get("shadow_opacity") is not None:
                argv += ["--shadow-opacity", str(float(req["shadow_opacity"]))]

            try:
                args = pipeline.build_parser().parse_args(argv)
                report = pipeline.run(args)
            except Exception as exc:  # noqa: BLE001
                self._send(500, {"ok": False, "status": "Invalid",
                                 "error_reason": f"{type(exc).__name__}: {exc}"})
                return

            if report.get("status") == "Done" and dst.exists():
                report["output_base64"] = base64.b64encode(dst.read_bytes()).decode("ascii")
                self._send(200, report)
            else:
                # 422 for a QA rejection, 500 for a genuine internal failure
                code = 422 if report.get("status") == "Retry" else 500
                self._send(code, report)


def main() -> int:
    global TOKEN, VERBOSE
    ap = argparse.ArgumentParser(description="HTTP wrapper for the CoinDuel art pipeline")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--token", default=os.environ.get("COINDUEL_ART_TOKEN", ""))
    ap.add_argument("--verbose", action="store_true")
    a = ap.parse_args()

    TOKEN = a.token
    VERBOSE = a.verbose
    if not TOKEN:
        print("WARNING: no --token set; anyone who can reach this port can run it.",
              file=sys.stderr)

    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    print(f"CoinDuel art pipeline listening on http://{a.host}:{a.port}", flush=True)
    print("  GET  /health   -> liveness", flush=True)
    print("  POST /run      -> cutout + QA + paper-cut finish", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nbye", flush=True)
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
