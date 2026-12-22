#!/usr/bin/env python3
"""
CoinDuel Art Checker - a double-clickable desktop app.

For people who should NOT have to touch Python or a terminal. Drag a generated
PNG onto the window (or click Select Image), press Check, and read the verdict:

    green  = passed QA, the cleaned-up asset is ready
    red    = failed QA, with the exact reason to fix

The heavy lifting is still coinduel_art_pipeline.py; this file is only a front
end. Build a standalone .exe with tools/art_pipeline/build_exe.ps1.

Run from source:
    python tools/art_pipeline/gui.py
"""

from __future__ import annotations

import argparse
import os
import sys
import threading
import traceback
from pathlib import Path

import tkinter as tk
from tkinter import filedialog, messagebox, ttk

sys.path.insert(0, str(Path(__file__).resolve().parent))
import coinduel_art_pipeline as pipeline  # noqa: E402

APP_TITLE = "CoinDuel 美术检查器"

# Presets mirror Style_Rules in the Google Sheet. Keeping them here means the
# app works standalone, without any sheet or n8n.
PRESETS = {
    "coin_token": {
        "label": "金币 / coin_token",
        "width": 1024,
        "height": 1024,
        "fill_min": 0.73,
        "fill_max": 0.83,
        "need_cutout": True,
        "punch_holes": False,
        "allow_edge_bleed": False,
        "shadow_opacity": 0.22,
    },
    "board_surface": {
        "label": "棋盘底 / board_surface",
        "width": 1920,
        "height": 1080,
        "fill_min": 0.98,
        "fill_max": 1.00,
        "need_cutout": False,
        "punch_holes": False,
        "allow_edge_bleed": True,
        "shadow_opacity": 0.0,
    },
    "board_frame": {
        "label": "棋盘框 / board_frame",
        "width": 1920,
        "height": 1080,
        "fill_min": 0.00,
        "fill_max": 1.00,
        "need_cutout": True,
        "punch_holes": True,
        "allow_edge_bleed": True,
        "shadow_opacity": 0.0,
    },
    "ui_element": {
        "label": "界面元素 / ui_element",
        "width": 512,
        "height": 512,
        "fill_min": 0.60,
        "fill_max": 0.80,
        "need_cutout": True,
        "punch_holes": False,
        "allow_edge_bleed": False,
        "shadow_opacity": 0.22,
    },
}

BG = "#1e1f26"
FG = "#e8e8ee"
MUTED = "#9a9aa8"
OK = "#2ecc71"
BAD = "#e74c3c"
CARD = "#2a2c36"


class App:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.src: Path | None = None
        self.out_dir = Path.home() / "Desktop" / "CoinDuel_Checked"
        self.last_report: dict | None = None
        self.busy = False

        root.title(APP_TITLE)
        root.configure(bg=BG)
        root.geometry("620x600")
        root.minsize(560, 540)

        self._build_ui()

    # ------------------------------------------------------------------ layout
    def _build_ui(self) -> None:
        pad = {"padx": 18}

        tk.Label(
            self.root, text="CoinDuel 美术检查器", bg=BG, fg=FG,
            font=("Segoe UI", 18, "bold"),
        ).pack(pady=(18, 2))

        tk.Label(
            self.root,
            text="把生成的 PNG 拖进来，按「开始检查」。通过就自动去背、加立体感。",
            bg=BG, fg=MUTED, font=("Segoe UI", 9), wraplength=560,
        ).pack(pady=(0, 12))

        # --- drop area
        self.drop = tk.Frame(
            self.root, bg=CARD, highlightthickness=2,
            highlightbackground="#3a3d4a",
        )
        self.drop.pack(fill="x", **pad)
        self.drop_label = tk.Label(
            self.drop,
            text="拖放图片到这里\n\n或者点击下面按钮选择",
            bg=CARD, fg=MUTED, font=("Segoe UI", 11), pady=28,
        )
        self.drop_label.pack(fill="both", expand=True)
        self.drop.bind("<Button-1>", lambda _e: self.pick_file())
        self.drop_label.bind("<Button-1>", lambda _e: self.pick_file())

        tk.Button(
            self.root, text="选择图片…", command=self.pick_file,
            bg="#3d5afe", fg="white", relief="flat",
            font=("Segoe UI", 10, "bold"), cursor="hand2", pady=6,
        ).pack(fill="x", **pad, pady=(12, 10))

        # --- preset
        row = tk.Frame(self.root, bg=BG)
        row.pack(fill="x", **pad, pady=(2, 0))
        tk.Label(row, text="素材类型", bg=BG, fg=MUTED,
                 font=("Segoe UI", 9)).pack(side="left")
        self.preset_var = tk.StringVar(value="coin_token")
        self.preset_box = ttk.Combobox(
            row, state="readonly", width=26,
            values=[p["label"] for p in PRESETS.values()],
        )
        self.preset_box.set(PRESETS["coin_token"]["label"])
        self.preset_box.pack(side="left", padx=10)

        # --- run button
        self.run_btn = tk.Button(
            self.root, text="开始检查", command=self.start_check,
            bg="#00b894", fg="white", relief="flat",
            font=("Segoe UI", 12, "bold"), cursor="hand2", pady=9,
        )
        self.run_btn.pack(fill="x", **pad, pady=(14, 10))

        # --- result
        self.result = tk.Text(
            self.root, height=11, bg=CARD, fg=FG, relief="flat",
            font=("Consolas", 9), wrap="word", padx=12, pady=10,
        )
        self.result.pack(fill="both", expand=True, **pad)
        self.result.insert("1.0", "等待图片…")
        self.result.configure(state="disabled")

        self.status = tk.Label(
            self.root, text="", bg=BG, fg=MUTED, font=("Segoe UI", 9),
            anchor="w",
        )
        self.status.pack(fill="x", **pad, pady=(0, 12))

        self._enable_drop()

    # -------------------------------------------------------------- drag/drop
    def _enable_drop(self) -> None:
        """Enable native Windows drag-and-drop without extra dependencies."""
        try:
            import ctypes
            from ctypes import wintypes

            root_id = self.root.winfo_id()
            parent = ctypes.windll.user32.GetParent(root_id)
            self.root.update()

            WM_DROPFILES = 0x0233
            GWL_EXSTYLE = -20
            WS_EX_ACCEPTFILES = 0x00000010

            hwnd = parent or root_id
            style = ctypes.windll.user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
            ctypes.windll.user32.SetWindowLongW(
                hwnd, GWL_EXSTYLE, style | WS_EX_ACCEPTFILES
            )
            ctypes.windll.shell32.DragAcceptFiles(hwnd, True)

            WNDPROC = ctypes.WINFUNCTYPE(
                ctypes.c_long, wintypes.HWND, ctypes.c_uint,
                wintypes.WPARAM, wintypes.LPARAM,
            )
            old_proc = ctypes.windll.user32.SetWindowLongW
            old_proc.restype = ctypes.c_long

            def handler(h, msg, wparam, lparam):
                if msg == WM_DROPFILES:
                    self._on_drop(wparam)
                    return 0
                return ctypes.windll.user32.CallWindowProcW(
                    self._old, h, msg, wparam, lparam
                )

            self._proc = WNDPROC(handler)
            # Subclassing: store the previous proc so messages still pass through.
            GWLP_WNDPROC = -4
            self._old = ctypes.windll.user32.SetWindowLongW(
                hwnd, GWLP_WNDPROC, ctypes.cast(self._proc, ctypes.c_void_p)
            )
        except Exception:  # noqa: BLE001
            # Drag/drop is a convenience; the Select button always works.
            pass

    def _on_drop(self, hdrop) -> None:
        try:
            import ctypes

            shell32 = ctypes.windll.shell32
            count = shell32.DragQueryFileW(hdrop, 0xFFFFFFFF, None, 0)
            if count:
                buf = ctypes.create_unicode_buffer(1024)
                shell32.DragQueryFileW(hdrop, 0, buf, 1024)
                path = Path(buf.value)
                if path.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
                    self.set_file(path)
                else:
                    messagebox.showwarning(APP_TITLE, "请拖入 PNG / JPG / WEBP 图片。")
            shell32.DragFinish(hdrop)
        except Exception:  # noqa: BLE001
            pass

    # ------------------------------------------------------------------ inputs
    def pick_file(self) -> None:
        path = filedialog.askopenfilename(
            title="选择生成的图片",
            filetypes=[("图片", "*.png *.jpg *.jpeg *.webp"), ("全部文件", "*.*")],
        )
        if path:
            self.set_file(Path(path))

    def set_file(self, path: Path) -> None:
        self.src = path
        self.drop_label.configure(
            text=f"已选择：\n{path.name}\n\n点击可更换",
            fg=FG,
        )
        self.drop.configure(highlightbackground="#3d5afe")
        self._set_status(str(path.parent))
        # Guess the preset from the filename where possible.
        name = path.stem.lower()
        guess = "coin_token"
        if "board" in name or "surface" in name:
            guess = "board_surface"
        elif "frame" in name:
            guess = "board_frame"
        elif "ui_" in name or "button" in name or "pill" in name:
            guess = "ui_element"
        self.preset_var.set(guess)
        self.preset_box.set(PRESETS[guess]["label"])

    def _set_status(self, text: str) -> None:
        self.status.configure(text=text)

    def _write_result(self, text: str, colour: str = FG) -> None:
        self.result.configure(state="normal")
        self.result.delete("1.0", "end")
        self.result.insert("1.0", text)
        self.result.configure(state="disabled", fg=colour)

    # ------------------------------------------------------------------- check
    def start_check(self) -> None:
        if self.busy:
            return
        if not self.src or not self.src.exists():
            messagebox.showinfo(APP_TITLE, "先选一张图片。")
            return

        self.busy = True
        self.run_btn.configure(state="disabled", text="检查中…")
        self._write_result("处理中，请稍候…", MUTED)
        threading.Thread(target=self._worker, daemon=True).start()

    def _preset_key(self) -> str:
        label = self.preset_box.get()
        for key, val in PRESETS.items():
            if val["label"] == label:
                return key
        return "coin_token"

    def _worker(self) -> None:
        try:
            report = self._run_pipeline()
        except Exception:  # noqa: BLE001
            report = {
                "status": "Invalid",
                "error_reason": traceback.format_exc(limit=3),
            }
        self.root.after(0, lambda: self._finish(report))

    def _run_pipeline(self) -> dict:
        key = self._preset_key()
        p = PRESETS[key]
        self.out_dir.mkdir(parents=True, exist_ok=True)
        out = self.out_dir / f"{self.src.stem}_approved.png"

        argv = [
            "--in", str(self.src),
            "--out", str(out),
            "--asset-id", self.src.stem,
            "--layer-type", key,
            "--theme", "classic",
            "--need-cutout", str(p["need_cutout"]).lower(),
            "--punch-holes", str(p["punch_holes"]).lower(),
            "--allow-edge-bleed", str(p["allow_edge_bleed"]).lower(),
            "--width", str(p["width"]),
            "--height", str(p["height"]),
            "--fill-min", str(p["fill_min"]),
            "--fill-max", str(p["fill_max"]),
            "--shadow-opacity", str(p["shadow_opacity"]),
        ]
        args = pipeline.build_parser().parse_args(argv)
        report = pipeline.run(args)
        report["_out"] = str(out)
        return report

    def _finish(self, report: dict) -> None:
        self.busy = False
        self.run_btn.configure(state="normal", text="开始检查")
        self.last_report = report

        status = report.get("status")
        metrics = report.get("metrics") or {}

        if status == "Done":
            lines = [
                "✓ 通过质检",
                "",
                f"填充率    {metrics.get('fill_pct', '?')}"
                f"   （要求 {metrics.get('fill_min'):.0%}"
                f"–{metrics.get('fill_max'):.0%}）",
                f"尺寸      {metrics.get('width')} × {metrics.get('height')}",
                f"居中偏差  {metrics.get('center_dev', 0):.3f}",
                "",
                "已生成去背 + 立体化的成品：",
                report.get("_out", ""),
            ]
            warns = report.get("warnings") or []
            if warns:
                lines += ["", "提醒："] + [f"· {w}" for w in warns]
            self._write_result("\n".join(lines), OK)
            self._set_status("完成 — 成品已保存到桌面 CoinDuel_Checked 文件夹")
        else:
            reason = report.get("error_reason") or "未知原因"
            lines = [
                "✗ 未通过",
                "",
                f"原因：{reason}",
                "",
                "改这一处，重新生成后再检查：",
                self._hint(reason),
            ]
            if metrics:
                lines += [
                    "",
                    f"实测填充率 {metrics.get('fill_pct', '?')}"
                    f"，尺寸 {metrics.get('width')}×{metrics.get('height')}",
                ]
            self._write_result("\n".join(lines), BAD)
            self._set_status("未通过 — 按上面的提示修改后重试")

    @staticmethod
    def _hint(reason: str) -> str:
        r = reason.lower()
        if "fill ratio" in r and "below" in r:
            return "主体太小。提示词里加上「filling most of the frame」，\n或让生成器把主体画大一点。"
        if "fill ratio" in r and "above" in r:
            return "主体太大，贴到边缘了。加「centered, with margin around it」。"
        if "aspect" in r:
            return "宽高比不对。检查生成器输出尺寸是否等于规格要求。"
        if "off-centre" in r or "off-center" in r:
            return "主体偏位。加「centered composition」。"
        if "clipped" in r or "edge" in r:
            return "主体被画布切到。加「centered and not cropped」。"
        if "solidity" in r:
            return "形状太破碎/空心。让主体是完整实心块面。"
        return "对照规格说明，修正上面这条原因后重新生成。"


def main() -> int:
    # --selftest lets the build script prove the frozen .exe can actually run
    # the pipeline. Without it a missing Pillow/numpy only shows up the first
    # time a real user clicks "Check", inside a windowed exe with no console.
    if "--selftest" in sys.argv:
        return _selftest()

    root = tk.Tk()
    try:
        root.call("tk", "scaling", 1.25)
    except Exception:  # noqa: BLE001
        pass
    App(root)
    root.mainloop()
    return 0


def _selftest() -> int:
    import tempfile
    import traceback as tb

    from PIL import Image, ImageDraw

    # A windowed exe has no console, so stdout is discarded. Write a log file
    # next to the executable AND exit non-zero on failure, so the build script
    # can verify the frozen bundle from the outside.
    # When frozen, sys.executable is the .exe; when run as a script it is
    # python.exe, so fall back to this file's folder.
    if getattr(sys, "frozen", False):
        log_dir = Path(sys.executable).parent
    else:
        log_dir = Path(__file__).resolve().parent
    log_path = log_dir / "selftest.log"
    lines: list[str] = []

    def log(msg: str) -> None:
        lines.append(str(msg))

    try:
        # 1. the bundled engine is importable
        log(f"engine import: OK {pipeline.__version__}")
        log(f"Pillow: {Image.__version__ if hasattr(Image, '__version__') else 'ok'}")
        import numpy

        log(f"numpy: {numpy.__version__}")

        # 2. draw a coin-like subject at ~78% fill, which should pass coin_token
        with tempfile.TemporaryDirectory() as td:
            src = Path(td) / "selftest.png"
            out = Path(td) / "selftest_out.png"

            im = Image.new("RGB", (1024, 1024), "white")
            d = ImageDraw.Draw(im)
            # circle inscribed in the frame == pi/4 ~= 78.5% fill
            d.ellipse([2, 2, 1021, 1021], fill=(253, 216, 93), outline="black", width=8)
            im.save(src)

            argv = [
                "--in", str(src), "--out", str(out),
                "--asset-id", "selftest", "--layer-type", "coin_token",
                "--theme", "classic", "--need-cutout", "true",
                "--punch-holes", "false", "--allow-edge-bleed", "false",
                "--width", "1024", "--height", "1024",
                "--fill-min", "0.73", "--fill-max", "0.83",
                "--shadow-opacity", "0.22",
            ]
            report = pipeline.run(pipeline.build_parser().parse_args(argv))
            log(f"pipeline status: {report.get('status')}")
            log(f"fill: {(report.get('metrics') or {}).get('fill_pct')}")

            if report.get("status") != "Done":
                log(f"FAILED: {report.get('error_reason')}")
                return _write_log(log_path, lines, 1)
            if not out.exists():
                log("FAILED: no output written")
                return _write_log(log_path, lines, 1)
            log(f"output written: {out.stat().st_size} bytes")

        log("SELFTEST OK")
        return _write_log(log_path, lines, 0)

    except Exception:  # noqa: BLE001
        log("EXCEPTION:\n" + tb.format_exc())
        return _write_log(log_path, lines, 1)


def _write_log(path: Path, lines: list[str], code: int) -> int:
    try:
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    return code


if __name__ == "__main__":
    sys.exit(main())
