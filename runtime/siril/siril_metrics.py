"""Pure-NumPy 32-bit astrophotography diagnostics and STF rendering for Bifrost Siril.

Produces response shapes 100% compatible with Bifrost Studio and PixInsight native C++20 metrics:
- histogram (32-bit quantiles, clipping rates, CIE L*)
- noise (per-channel robust high-frequency MAD noise)
- gradient (NxN tile background medians, corner spread, fitted plane)
- neutrality (linear and post-stretch background color balance)
- psf (5-zone FWHM/eccentricity/thetaDeg, bright-star RGB radial profiles, 32-bit Star Post-Processing Audit)
- wcs (astrometric scale, FOV, rotation, center RA/Dec, point transforms)
- render (MTF auto/unlinked/asis stretch, ROI crop, resize, JPEG/PNG encoding)
"""

from __future__ import annotations

import math
import os
import shutil
import struct
import subprocess
import tempfile
import zlib
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

try:
    from PIL import Image as _PILImage  # type: ignore
    from PIL import ImageDraw as _PILImageDraw  # type: ignore
    from PIL import ImageFont as _PILImageFont  # type: ignore
except Exception:
    _PILImage = None
    _PILImageDraw = None
    _PILImageFont = None


def normalize_pixels(arr: np.ndarray, top_down: bool = True) -> np.ndarray:
    """Convert Siril pixel array (C, H, W) or (H, W) to float32 (C, H, W) in [0, 1], optionally flipping FITS bottom-up to top-down."""
    a = np.asarray(arr)
    if a.ndim == 2:
        a = a[np.newaxis, :, :]
    elif a.ndim != 3:
        raise ValueError(f"Expected 2D or 3D pixel array, got shape {a.shape}")

    if a.dtype == np.uint16:
        out = a.astype(np.float32) * (1.0 / 65535.0)
    elif a.dtype == np.uint8:
        out = a.astype(np.float32) * (1.0 / 255.0)
    elif a.dtype == np.int16:
        out = (a.astype(np.float32) + 32768.0) * (1.0 / 65535.0)
    else:
        out = a.astype(np.float32, copy=False)

    if top_down:
        out = out[:, ::-1, :]
    return np.ascontiguousarray(out)


def normalize_hwc_pixels(arr: np.ndarray, top_down: bool = True) -> np.ndarray:
    """Convert (H, W) or (H, W, C) top-down pixel array (e.g. Seti Astro Suite Pro) to float32 (C, H, W) top-down."""
    a = np.asarray(arr)
    if a.ndim == 2:
        chw = a[np.newaxis, :, :]
    elif a.ndim == 3:
        if a.shape[2] == 1:
            chw = a[:, :, 0][np.newaxis, :, :]
        else:
            chw = np.transpose(a[:, :, :3], (2, 0, 1))
    else:
        raise ValueError(f"Expected 2D or 3D (H, W, C) pixel array, got shape {a.shape}")

    if chw.dtype == np.uint16:
        out = chw.astype(np.float32) * (1.0 / 65535.0)
    elif chw.dtype == np.uint8:
        out = chw.astype(np.float32) * (1.0 / 255.0)
    elif chw.dtype == np.int16:
        out = (chw.astype(np.float32) + 32768.0) * (1.0 / 65535.0)
    else:
        out = chw.astype(np.float32, copy=False)

    if not top_down:
        out = out[:, ::-1, :]
    return np.ascontiguousarray(out)


def _mtf(x: np.ndarray, m: float) -> np.ndarray:
    if m <= 0.0:
        return np.ones_like(x, dtype=np.float32)
    if m >= 1.0:
        return np.zeros_like(x, dtype=np.float32)
    if abs(m - 0.5) < 1e-6:
        return x
    num = (m - 1.0) * x
    den = (2.0 * m - 1.0) * x - m
    out = np.divide(num, den, out=np.zeros_like(x, dtype=np.float32), where=np.abs(den) > 1e-12)
    return np.clip(out, 0.0, 1.0)


def _stf_params_for_plane(plane: np.ndarray, target_bg: float = 0.25, shadows_clip: float = -2.8) -> Tuple[float, float, float]:
    h, w = plane.shape
    step = max(1, int(math.sqrt((h * w) / 200_000.0)))
    sample = plane[::step, ::step].ravel()
    sample = sample[np.isfinite(sample)]
    if sample.size == 0:
        return 0.0, 0.5, 1.0
    med = float(np.median(sample))
    mad = float(np.median(np.abs(sample - med))) * 1.4826
    if mad < 1e-7:
        p01, p99 = np.percentile(sample, [0.5, 99.5])
        if p99 > p01 + 1e-7:
            return float(p01), 0.5, float(p99)
        return 0.0, 0.5, 1.0

    c0 = max(0.0, min(1.0, med + shadows_clip * mad))
    if med > 0.5:
        # Already bright/inverted
        c1 = min(1.0, med - shadows_clip * mad)
        c0 = 0.0
    else:
        c1 = 1.0

    x = (med - c0) / max(1e-7, c1 - c0)
    x = max(1e-6, min(1.0 - 1e-6, x))
    # Solve MTF(x, m) = target_bg -> m = x*(target_bg - 1) / (2*target_bg*x - target_bg - x)
    denom = (2.0 * target_bg * x) - target_bg - x
    m = (x * (target_bg - 1.0)) / denom if abs(denom) > 1e-9 else 0.5
    m = max(1e-5, min(1.0 - 1e-5, float(m)))
    return c0, m, c1


def apply_stf_to_uint8(
    chw: np.ndarray,
    stf: str = "auto",
    rect: Optional[Sequence[int]] = None,
    max_edge: int = 1600,
) -> Tuple[np.ndarray, Tuple[int, int, int, int], str]:
    """Stretch float32 (C, H, W) to uint8 (outH, outW, 3), applying optional crop & resize."""
    c, h, w = chw.shape
    if rect is not None and len(rect) == 4:
        x0 = max(0, min(w - 1, int(round(rect[0]))))
        y0 = max(0, min(h - 1, int(round(rect[1]))))
        x1 = max(x0 + 1, min(w, int(round(rect[2]))))
        y1 = max(y0 + 1, min(h, int(round(rect[3]))))
    else:
        x0, y0, x1, y1 = 0, 0, w, h

    # Compute STF parameters from the full frame so ROI crops preserve global brightness consistency.
    mode = stf if stf in ("auto", "auto_unlinked", "asis", "view") else "auto"
    effective_mode = "auto" if mode == "view" else mode

    sub = chw[:, y0:y1, x0:x1]
    sh, sw = sub.shape[1], sub.shape[2]

    # Downsample BEFORE stretching when resizing down for speed on 24MP+ images.
    max_dim = max(sw, sh)
    if max_edge > 0 and max_dim > max_edge:
        scale = max_edge / float(max_dim)
        out_w = max(1, int(round(sw * scale)))
        out_h = max(1, int(round(sh * scale)))
        yi = np.clip((np.arange(out_h, dtype=np.float32) + 0.5) * (sh / out_h) - 0.5, 0, sh - 1).astype(np.int32)
        xi = np.clip((np.arange(out_w, dtype=np.float32) + 0.5) * (sw / out_w) - 0.5, 0, sw - 1).astype(np.int32)
        work = sub[:, yi[:, None], xi[None, :]]
    else:
        work = sub

    work = np.nan_to_num(work, nan=0.0, posinf=1.0, neginf=0.0)
    work = np.clip(work, 0.0, 1.0)

    if effective_mode == "asis":
        stretched = work
    elif effective_mode == "auto_unlinked" or c == 1:
        planes = []
        for ch_idx in range(c):
            c0, m, c1 = _stf_params_for_plane(chw[ch_idx])
            norm = np.clip((work[ch_idx] - c0) / max(1e-7, c1 - c0), 0.0, 1.0)
            planes.append(_mtf(norm, m))
        stretched = np.stack(planes, axis=0)
    else:
        # Linked RGB STF (average channel shadow clip & midtone balance like PixInsight/Siril linked autostretch)
        params = [_stf_params_for_plane(chw[ch_idx]) for ch_idx in range(min(3, c))]
        c0 = float(np.mean([p[0] for p in params]))
        m = float(np.mean([p[1] for p in params]))
        c1 = float(np.mean([p[2] for p in params]))
        norm = np.clip((work - c0) / max(1e-7, c1 - c0), 0.0, 1.0)
        stretched = _mtf(norm, m)

    if stretched.shape[0] == 1:
        rgb = np.repeat(stretched[0][:, :, None], 3, axis=2)
    else:
        rgb = np.transpose(stretched[:3], (1, 2, 0))

    rgb8 = np.clip(np.rint(rgb * 255.0), 0, 255).astype(np.uint8)
    return np.ascontiguousarray(rgb8), (x0, y0, x1, y1), mode


def encode_png_bytes(rgb8: np.ndarray) -> bytes:
    """Zero-dependency pure-Python + zlib 8-bit RGB PNG encoder."""
    h, w, c = rgb8.shape
    assert c == 3
    raw = np.empty((h, w * 3 + 1), dtype=np.uint8)
    raw[:, 0] = 0  # Filter type 0 (None)
    raw[:, 1:] = rgb8.reshape(h, w * 3)
    compressed = zlib.compress(raw.tobytes(), level=2)

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag)
        crc = zlib.crc32(data, crc) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", compressed) + chunk(b"IEND", b"")


def write_encoded_image(rgb8: np.ndarray, output_path: str, quality: int = 90) -> str:
    """Write rgb8 to output_path. Returns actual MIME type ('image/jpeg' or 'image/png')."""
    ext = os.path.splitext(output_path)[1].lower()
    want_jpeg = ext in (".jpg", ".jpeg")

    if _PILImage is not None:
        img = _PILImage.fromarray(rgb8, mode="RGB")
        if want_jpeg:
            img.save(output_path, format="JPEG", quality=max(40, min(100, int(quality))), optimize=True)
            return "image/jpeg"
        img.save(output_path, format="PNG")
        return "image/png"

    png_bytes = encode_png_bytes(rgb8)
    if want_jpeg and shutil.which("sips"):
        fd, tmp_png = tempfile.mkstemp(suffix=".png", prefix="bifrost-sips-")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(png_bytes)
            proc = subprocess.run(
                ["sips", "-s", "format", "jpeg", "-s", "formatOptions", str(max(40, min(100, int(quality)))),
                 tmp_png, "--out", output_path],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=15,
                check=False,
            )
            if proc.returncode == 0 and os.path.isfile(output_path) and os.path.getsize(output_path) > 0:
                return "image/jpeg"
        finally:
            try:
                os.unlink(tmp_png)
            except OSError:
                pass

    with open(output_path, "wb") as f:
        f.write(png_bytes)
    return "image/png"


def render_compare_plate(
    views: Sequence[Tuple[str, str, np.ndarray]],
    output_path: str,
    stf: str = "auto",
    rect: Optional[Sequence[int]] = None,
    max_tile_edge: int = 900,
    columns: Optional[int] = None,
    quality: int = 92,
    stf_overrides: Optional[Sequence[Optional[str]]] = None,
) -> Dict[str, Any]:
    """Render 2..4 views into a labeled side-by-side comparison JPEG/PNG plate.

    Each entry in `views` is `(view_id, label, chw_float32_top_down)`.
    Optional `stf_overrides` lets disk reference images stay 'asis' while linear views use 'auto'.
    """
    if len(views) < 2:
        raise ValueError("render_compare_plate requires at least 2 views")

    rendered: List[Tuple[str, str, np.ndarray, Tuple[int, int, int, int]]] = []
    effective_mode = stf
    for idx, (vid, label, chw) in enumerate(views):
        tile_stf = stf_overrides[idx] if (stf_overrides and idx < len(stf_overrides) and stf_overrides[idx]) else stf
        tile_rect = None if (stf_overrides and idx < len(stf_overrides) and stf_overrides[idx] == "asis") else rect
        rgb8, crop_rect, mode = apply_stf_to_uint8(chw, stf=tile_stf, rect=tile_rect, max_edge=max_tile_edge)
        if idx == 0:
            effective_mode = mode
        rendered.append((vid, label, rgb8, crop_rect))

    n = len(rendered)
    cols = max(1, min(4, int(columns))) if columns else (2 if n <= 4 else 3)
    cols = min(cols, n)
    rows = (n + cols - 1) // cols

    tile_w = max(r[2].shape[1] for r in rendered)
    tile_h = max(r[2].shape[0] for r in rendered)
    pad = 10
    header_h = 28 if (_PILImage is not None and _PILImageDraw is not None) else 0

    cell_w = tile_w
    cell_h = tile_h + header_h
    plate_w = cols * cell_w + (cols + 1) * pad
    plate_h = rows * cell_h + (rows + 1) * pad

    canvas = np.full((plate_h, plate_w, 3), 20, dtype=np.uint8)
    tiles_meta: List[Dict[str, Any]] = []

    for idx, (vid, label, rgb8, crop_rect) in enumerate(rendered):
        row = idx // cols
        col = idx % cols
        x0 = pad + col * (cell_w + pad)
        y0 = pad + row * (cell_h + pad)
        th, tw = rgb8.shape[0], rgb8.shape[1]
        ox = x0 + (tile_w - tw) // 2
        oy = y0 + header_h + (tile_h - th) // 2
        canvas[oy:oy + th, ox:ox + tw, :] = rgb8
        tiles_meta.append({
            "viewId": vid,
            "label": label,
            "width": tw,
            "height": th,
            "cropRect": list(crop_rect),
            "offset": [ox, oy],
        })

    if _PILImage is not None and _PILImageDraw is not None and header_h > 0:
        pil_img = _PILImage.fromarray(canvas, mode="RGB")
        draw = _PILImageDraw.Draw(pil_img)
        font = None
        if _PILImageFont is not None:
            try:
                font = _PILImageFont.load_default()
            except Exception:
                font = None
        for idx, (vid, label, _rgb8, _crop) in enumerate(rendered):
            row = idx // cols
            col = idx % cols
            x0 = pad + col * (cell_w + pad)
            y0 = pad + row * (cell_h + pad)
            draw.rectangle([x0, y0, x0 + cell_w - 1, y0 + header_h - 1], fill=(32, 36, 44))
            draw.text((x0 + 8, y0 + 7), str(label)[:64], fill=(235, 240, 248), font=font)
        canvas = np.asarray(pil_img, dtype=np.uint8)

    mime = write_encoded_image(canvas, output_path, quality=quality)
    return {
        "viewIds": [r[0] for r in rendered],
        "labels": [r[1] for r in rendered],
        "width": int(plate_w),
        "height": int(plate_h),
        "columns": int(cols),
        "rows": int(rows),
        "stfMode": effective_mode,
        "mimeType": mime,
        "tiles": tiles_meta,
    }


# ---------------------------------------------------------------------------
# Scientific 32-bit Diagnostics (Exact Bifrost Studio Schema)
# ---------------------------------------------------------------------------

def _channel_hist_stats(plane: np.ndarray) -> Dict[str, Any]:
    flat = plane.ravel()
    flat = flat[np.isfinite(flat)]
    n = int(flat.size)
    if n == 0:
        return {
            "count": 0, "min": 0.0, "max": 0.0, "mean": 0.0, "stdDev": 0.0,
            "p001": 0.0, "p01": 0.0, "p05": 0.0, "p25": 0.0, "p50": 0.0,
            "p75": 0.0, "p95": 0.0, "p99": 0.0, "p999": 0.0,
            "zeroClippedFrac": 0.0, "satClippedFrac": 0.0,
        }
    # Use 65536-bin exact histogram on clamped [0, 1] for O(N) quantiles identical to C++ PCL
    clamped = np.clip(flat, 0.0, 1.0)
    bins = np.bincount(np.rint(clamped * 65535.0).astype(np.int32), minlength=65536)
    cdf = np.cumsum(bins, dtype=np.int64)
    probs = [0.001, 0.01, 0.05, 0.25, 0.50, 0.75, 0.95, 0.99, 0.999]
    qs = [float(np.searchsorted(cdf, max(1, int(math.ceil(p * n))))) / 65535.0 for p in probs]
    zero_frac = float(np.count_nonzero(flat <= 1e-6)) / n
    sat_frac = float(np.count_nonzero(flat >= 1.0 - 1e-5)) / n
    return {
        "count": n,
        "min": float(np.min(flat)),
        "max": float(np.max(flat)),
        "mean": float(np.mean(flat)),
        "stdDev": float(np.std(flat)),
        "p001": qs[0],
        "p01": qs[1],
        "p05": qs[2],
        "p25": qs[3],
        "p50": qs[4],
        "p75": qs[5],
        "p95": qs[6],
        "p99": qs[7],
        "p999": qs[8],
        "zeroClippedFrac": zero_frac,
        "satClippedFrac": sat_frac,
    }


def compute_histogram(
    chw: np.ndarray,
    view_id: str,
    rect: Optional[Sequence[int]] = None,
    include_luminance: bool = True,
) -> Dict[str, Any]:
    c, h, w = chw.shape
    if rect is not None and len(rect) == 4:
        x0 = max(0, min(w - 1, int(rect[0])))
        y0 = max(0, min(h - 1, int(rect[1])))
        x1 = max(x0 + 1, min(w, int(rect[2])))
        y1 = max(y0 + 1, min(h, int(rect[3])))
    else:
        x0, y0, x1, y1 = 0, 0, w, h
    sub = chw[:, y0:y1, x0:x1]
    per_ch = [_channel_hist_stats(sub[i]) for i in range(c)]
    out: Dict[str, Any] = {
        "viewId": view_id,
        "width": x1 - x0,
        "height": y1 - y0,
        "channels": c,
        "rect": [x0, y0, x1, y1],
        "perChannel": per_ch,
    }
    if include_luminance and c >= 3:
        lum = 0.2126 * sub[0] + 0.7152 * sub[1] + 0.0722 * sub[2]
        out["luminance"] = _channel_hist_stats(lum)
    return out


def compute_noise(chw: np.ndarray, view_id: str) -> Dict[str, Any]:
    """Per-channel robust high-frequency sky background noise via 2D Laplacian MAD estimator."""
    c, h, w = chw.shape
    names = ["R", "G", "B"] if c >= 3 else ["L"]
    channels: List[Dict[str, Any]] = []
    for idx in range(c):
        plane = chw[idx]
        if h >= 4 and w >= 4:
            # Immerkaer 2D fast noise variance kernel: [[1,-2,1],[-2,4,-2],[1,-2,1]] / 6
            lap = (
                plane[:-2, :-2] - 2.0 * plane[:-2, 1:-1] + plane[:-2, 2:]
                - 2.0 * plane[1:-1, :-2] + 4.0 * plane[1:-1, 1:-1] - 2.0 * plane[1:-1, 2:]
                + plane[2:, :-2] - 2.0 * plane[2:, 1:-1] + plane[2:, 2:]
            )
            step = max(1, int(math.sqrt(lap.size / 250_000.0)))
            sample = lap[::step, ::step].ravel()
            med_val = float(np.median(plane[::step, ::step]))
            mad_bg = float(np.median(np.abs(plane[::step, ::step] - med_val))) * 1.4826
            # Restrict to sky/background pixels (< median + 3*MAD)
            bg_mask = plane[1:-1:step, 1:-1:step].ravel() <= (med_val + max(3.0 * mad_bg, 0.02))
            bg_frac = float(np.mean(bg_mask)) if bg_mask.size else 1.0
            bg_lap = sample[bg_mask] if np.count_nonzero(bg_mask) >= 64 else sample
            sigma = float(np.median(np.abs(bg_lap - np.median(bg_lap)))) * 1.4826 / 6.0
        else:
            sigma = float(np.std(plane))
            bg_frac = 1.0
        channels.append({
            "channel": idx,
            "name": names[idx] if idx < len(names) else f"Ch{idx}",
            "sigma": sigma,
            "pixelFraction": round(bg_frac, 4),
        })
    return {"viewId": view_id, "method": "immerkaer-mad-32f", "channels": channels}


def compute_gradient(
    chw: np.ndarray,
    view_id: str,
    grid_size: int = 5,
    box_fraction: float = 0.04,
) -> Dict[str, Any]:
    c, h, w = chw.shape
    g = max(2, min(9, int(grid_size)))
    bw = max(8, int(round(w * box_fraction)))
    bh = max(8, int(round(h * box_fraction)))
    names = ["R", "G", "B"] if c >= 3 else ["L"]

    xs = [int(round((w - bw) * (i / (g - 1)))) for i in range(g)]
    ys = [int(round((h - bh) * (j / (g - 1)))) for j in range(g)]

    boxes: List[Dict[str, Any]] = []
    grid_vals = np.zeros((c, g, g), dtype=np.float64)
    for j, y0 in enumerate(ys):
        for i, x0 in enumerate(xs):
            meds: List[float] = []
            for ch in range(c):
                patch = chw[ch, y0:y0 + bh, x0:x0 + bw]
                m = float(np.median(patch))
                grid_vals[ch, j, i] = m
                meds.append(m)
            boxes.append({"i": i, "j": j, "x": x0 + bw // 2, "y": y0 + bh // 2, "medians": meds})

    # Normalized coordinates [-1, 1] for plane fit z = a + bx*u + by*v
    u_coords, v_coords = np.meshgrid(np.linspace(-1.0, 1.0, g), np.linspace(-1.0, 1.0, g))
    A = np.column_stack([np.ones(g * g), u_coords.ravel(), v_coords.ravel()])

    channels: List[Dict[str, Any]] = []
    mid = g // 2
    for ch in range(c):
        vals = grid_vals[ch]
        center_med = float(vals[mid, mid])
        corners = [float(vals[0, 0]), float(vals[0, -1]), float(vals[-1, 0]), float(vals[-1, -1])]
        spread = float(max(corners) - min(corners))
        denom = max(abs(center_med), 1e-6)
        spread_pct = (spread / denom) * 100.0
        max_dev_pct = float(np.max(np.abs(vals - center_med)) / denom) * 100.0
        try:
            coeffs, _, _, _ = np.linalg.lstsq(A, vals.ravel(), rcond=None)
            plane = {"a": float(coeffs[0]), "bx": float(coeffs[1]), "by": float(coeffs[2])}
        except Exception:
            plane = None
        channels.append({
            "channel": ch,
            "name": names[ch] if ch < len(names) else f"Ch{ch}",
            "centerMedian": center_med,
            "cornerMedians": corners,
            "cornerSpread": spread,
            "cornerSpreadPctOfCenter": spread_pct,
            "maxDeviationPct": max_dev_pct,
            "plane": plane,
        })

    return {
        "viewId": view_id,
        "gridSize": g,
        "boxWidth": bw,
        "boxHeight": bh,
        "channels": channels,
        "boxes": boxes,
    }


def compute_neutrality(
    chw: np.ndarray,
    view_id: str,
    mode: str = "linear",
    signal_channel: str = "R",
    target_samples: int = 150_000,
) -> Dict[str, Any]:
    c, h, w = chw.shape
    stride = max(1, int(math.sqrt((h * w) / max(1000, int(target_samples)))))
    if c < 3:
        lum = chw[0, ::stride, ::stride].ravel()
        return {
            "viewId": view_id,
            "mode": "poststretch" if mode == "poststretch" else "linear",
            "samples": int(lum.size),
            "stride": stride,
            "luminanceMedian": float(np.median(lum)) if lum.size else 0.0,
            "note": "Monochrome image; RGB neutrality requires 3 channels.",
        }

    r = chw[0, ::stride, ::stride].ravel()
    g = chw[1, ::stride, ::stride].ravel()
    b = chw[2, ::stride, ::stride].ravel()
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    n = int(lum.size)
    if n == 0:
        return {"viewId": view_id, "mode": mode, "samples": 0, "stride": stride}

    lum_med = float(np.median(lum))
    p15, p55 = np.percentile(lum, [15, 55])
    bg_mask = (lum >= p15) & (lum <= p55)
    if np.count_nonzero(bg_mask) < 32:
        bg_mask = np.ones(n, dtype=bool)
    br, bg, bb = float(np.median(r[bg_mask])), float(np.median(g[bg_mask])), float(np.median(b[bg_mask]))
    denom = max((br + bg + bb) / 3.0, 1e-6)
    spread_pct = ((max(br, bg, bb) - min(br, bg, bb)) / denom) * 100.0

    # Near-neutral darkest background pixels
    chroma = np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)
    nn_mask = bg_mask & (chroma <= np.percentile(chroma[bg_mask], 60))
    nn_count = int(np.count_nonzero(nn_mask))
    if nn_count >= 16:
        nn_r, nn_g, nn_b = float(np.median(r[nn_mask])), float(np.median(g[nn_mask])), float(np.median(b[nn_mask]))
        bg_chroma = float(max(nn_r, nn_g, nn_b) - min(nn_r, nn_g, nn_b))
    else:
        nn_r, nn_g, nn_b, bg_chroma = br, bg, bb, float(max(br, bg, bb) - min(br, bg, bb))

    sig_idx = {"R": 0, "G": 1, "B": 2}.get(signal_channel.upper(), 0)
    sig = [r, g, b][sig_idx]
    p85 = float(np.percentile(lum, 85))
    faint_mask = (lum > p55) & (lum <= p85)
    bright_mask = lum > p85

    return {
        "viewId": view_id,
        "mode": "poststretch" if mode == "poststretch" else "linear",
        "samples": n,
        "stride": stride,
        "luminanceMedian": lum_med,
        "bandCount": int(np.count_nonzero(bg_mask)),
        "perChannelMedian": {"R": br, "G": bg, "B": bb},
        "spreadPct": spread_pct,
        "nearNeutral": {
            "count": nn_count,
            "perChannelMedian": {"R": nn_r, "G": nn_g, "B": nn_b},
            "bgChroma": bg_chroma,
        },
        "faint": {
            "count": int(np.count_nonzero(faint_mask)),
            "signalMedian": float(np.median(sig[faint_mask])) if np.any(faint_mask) else None,
        },
        "bright": {
            "count": int(np.count_nonzero(bright_mask)),
            "signalMedian": float(np.median(sig[bright_mask])) if np.any(bright_mask) else None,
        },
    }


# ---------------------------------------------------------------------------
# Star Detection, 5-Zone PSF Tilt & 32-bit Star Post-Processing Artifact Audit
# ---------------------------------------------------------------------------

def _rgb_to_hsl(r: float, g: float, b: float) -> Tuple[float, float, float]:
    mx = max(r, g, b)
    mn = min(r, g, b)
    l = 0.5 * (mx + mn)
    d = mx - mn
    if d <= 1e-7:
        return 0.0, 0.0, l
    s = d / (2.0 - mx - mn) if l > 0.5 else d / max(1e-7, mx + mn)
    if mx == r:
        h = ((g - b) / d + (6.0 if g < b else 0.0)) * 60.0
    elif mx == g:
        h = ((b - r) / d + 2.0) * 60.0
    else:
        h = ((r - g) / d + 4.0) * 60.0
    return h % 360.0, max(0.0, min(1.0, s)), max(0.0, min(1.0, l))


def _classify_fringe_hue(h: float) -> str:
    h = h % 360.0
    if 260 <= h < 305:
        return "purple"
    if 305 <= h < 342:
        return "magenta"
    if 82 <= h < 162:
        return "green"
    if 162 <= h < 205:
        return "cyan"
    if 205 <= h < 260:
        return "blue"
    if h >= 342 or h < 22:
        return "red"
    return "amber"


def _is_non_planckian_hue(h: float, s: float) -> bool:
    if s < 0.22:
        return False
    h = h % 360.0
    return (80.0 <= h <= 165.0) or (275.0 <= h <= 340.0)


def _detect_stars_numpy(lum: np.ndarray, max_stars: int = 500) -> List[Dict[str, float]]:
    """Fast vectorized fallback star detector when Siril native PSF list isn't available (e.g., on snapshots)."""
    h, w = lum.shape
    if h < 32 or w < 32:
        return []
    step = max(1, int(math.sqrt((h * w) / 200_000.0)))
    sample = lum[::step, ::step]
    bg = float(np.median(sample))
    mad = float(np.median(np.abs(sample - bg))) * 1.4826
    thresh = bg + max(6.0 * mad, 0.04)

    # 3x3 local maxima in interior
    core = lum[1:-1, 1:-1]
    is_max = (
        (core > thresh)
        & (core >= lum[:-2, :-2]) & (core >= lum[:-2, 1:-1]) & (core >= lum[:-2, 2:])
        & (core >= lum[1:-1, :-2]) & (core > lum[1:-1, 2:])
        & (core >= lum[2:, :-2]) & (core >= lum[2:, 1:-1]) & (core >= lum[2:, 2:])
    )
    ys, xs = np.nonzero(is_max)
    if ys.size == 0:
        return []
    ys = ys + 1
    xs = xs + 1
    peaks = lum[ys, xs]
    order = np.argsort(peaks)[::-1][: max(max_stars * 3, 600)]

    stars: List[Dict[str, float]] = []
    margin = 16
    used: List[Tuple[int, int]] = []
    for idx in order:
        x = int(xs[idx])
        y = int(ys[idx])
        if x < margin or x >= w - margin or y < margin or y >= h - margin:
            continue
        if any((x - ux) * (x - ux) + (y - uy) * (y - uy) < 100 for ux, uy in used):
            continue
        patch = lum[y - 8:y + 9, x - 8:x + 9]
        ring = np.concatenate([patch[0, :], patch[-1, :], patch[1:-1, 0], patch[1:-1, -1]])
        local_bg = float(np.median(ring))
        amp = float(patch[8, 8]) - local_bg
        if amp < max(4.0 * mad, 0.025):
            continue
        sub = np.clip(patch - local_bg, 0.0, None)
        total = float(np.sum(sub))
        if total <= 1e-6:
            continue
        gy, gx = np.mgrid[-8:9, -8:9]
        mx = float(np.sum(sub * gx) / total)
        my = float(np.sum(sub * gy) / total)
        dx = gx - mx
        dy = gy - my
        # Second-moment PSF estimate weighted within core
        wmask = sub >= (0.15 * amp)
        if np.count_nonzero(wmask) < 3:
            continue
        sw = sub[wmask]
        sw_sum = float(np.sum(sw))
        ixx = float(np.sum(sw * dx[wmask] ** 2) / sw_sum)
        iyy = float(np.sum(sw * dy[wmask] ** 2) / sw_sum)
        ixy = float(np.sum(sw * dx[wmask] * dy[wmask]) / sw_sum)
        tr = ixx + iyy
        det_term = math.sqrt(max(0.0, (ixx - iyy) ** 2 + 4.0 * ixy * ixy))
        l1 = max(0.08, 0.5 * (tr + det_term))
        l2 = max(0.08, 0.5 * (tr - det_term))
        fwhm_a = 2.3548 * math.sqrt(l1)
        fwhm_b = 2.3548 * math.sqrt(l2)
        if fwhm_a < 1.1 or fwhm_a > 18.0:
            continue
        theta_deg = 0.5 * math.degrees(math.atan2(2.0 * ixy, ixx - iyy))
        used.append((x, y))
        stars.append({
            "x": x + mx,
            "y": y + my,
            "fwhmX": fwhm_a,
            "fwhmY": fwhm_b,
            "thetaDeg": theta_deg,
            "peak": float(patch[8, 8]),
            "background": local_bg,
            "flux": total,
            "beta": 4.0,
            "saturated": bool(patch[8, 8] >= 0.985),
        })
        if len(stars) >= max_stars:
            break
    return stars


def _summarize_psf_zone(items: List[Dict[str, float]], res: Optional[float]) -> Dict[str, Any]:
    if not items:
        return {
            "count": 0, "fwhmPx": None, "fwhmXPx": None, "fwhmYPx": None, "fwhmArcsec": None,
            "eccentricity": None, "aspectRatio": None, "thetaDeg": None, "beta": None,
            "peakMedian": None, "fitMadMedian": None,
        }
    fxs = np.array([max(s["fwhmX"], s["fwhmY"]) for s in items], dtype=np.float64)
    fys = np.array([min(s["fwhmX"], s["fwhmY"]) for s in items], dtype=np.float64)
    fwhms = np.sqrt(fxs * fys)
    eccs = np.sqrt(np.clip(1.0 - (fys / np.maximum(fxs, 1e-6)) ** 2, 0.0, 1.0))
    aspects = fys / np.maximum(fxs, 1e-6)
    # Circular double-angle mean for orientation thetaDeg
    thetas = np.radians(np.array([s.get("thetaDeg", 0.0) for s in items], dtype=np.float64)) * 2.0
    mean_theta = 0.5 * math.degrees(math.atan2(float(np.mean(np.sin(thetas))), float(np.mean(np.cos(thetas)))))
    med_fwhm = float(np.median(fwhms))
    return {
        "count": len(items),
        "fwhmPx": med_fwhm,
        "fwhmXPx": float(np.median(fxs)),
        "fwhmYPx": float(np.median(fys)),
        "fwhmArcsec": med_fwhm * res if res is not None else None,
        "eccentricity": float(np.median(eccs)),
        "aspectRatio": float(np.median(aspects)),
        "thetaDeg": mean_theta,
        "beta": float(np.median([s.get("beta", 4.0) for s in items])),
        "peakMedian": float(np.median([s["peak"] for s in items])),
        "fitMadMedian": None,
    }


def _radial_profile(chw: np.ndarray, cx: float, cy: float, max_r: int = 12) -> Tuple[List[Optional[float]], Optional[List[Optional[float]]], Optional[List[Optional[float]]], Optional[List[Optional[float]]]]:
    c, h, w = chw.shape
    ix, iy = int(round(cx)), int(round(cy))
    x0, x1 = max(0, ix - max_r), min(w, ix + max_r + 1)
    y0, y1 = max(0, iy - max_r), min(h, iy + max_r + 1)
    if x1 <= x0 or y1 <= y0:
        empty = [None] * (max_r + 1)
        return empty, None, None, None
    yy, xx = np.mgrid[y0:y1, x0:x1]
    rr = np.rint(np.hypot(xx - cx, yy - cy)).astype(np.int32)
    is_rgb = c >= 3
    lum = (0.2126 * chw[0, y0:y1, x0:x1] + 0.7152 * chw[1, y0:y1, x0:x1] + 0.0722 * chw[2, y0:y1, x0:x1]) if is_rgb else chw[0, y0:y1, x0:x1]
    prof_l: List[Optional[float]] = []
    prof_r: List[Optional[float]] = []
    prof_g: List[Optional[float]] = []
    prof_b: List[Optional[float]] = []
    for r in range(max_r + 1):
        m = rr == r
        if not np.any(m):
            prof_l.append(None)
            if is_rgb:
                prof_r.append(None)
                prof_g.append(None)
                prof_b.append(None)
        else:
            prof_l.append(float(np.median(lum[m])))
            if is_rgb:
                prof_r.append(float(np.median(chw[0, y0:y1, x0:x1][m])))
                prof_g.append(float(np.median(chw[1, y0:y1, x0:x1][m])))
                prof_b.append(float(np.median(chw[2, y0:y1, x0:x1][m])))
    return (prof_l, prof_r, prof_g, prof_b) if is_rgb else (prof_l, None, None, None)


def _audit_star_post_processing(chw: np.ndarray, stars: List[Dict[str, float]]) -> Dict[str, Any]:
    """32-bit Star Post-Processing Artifact Audit matching C++20 StarArtifactAudit.h."""
    c, h, w = chw.shape
    is_color = c >= 3
    lum = (0.2126 * chw[0] + 0.7152 * chw[1] + 0.0722 * chw[2]) if is_color else chw[0]

    # Audit up to 120 brightest well-isolated stars
    candidates = sorted(stars, key=lambda s: s["peak"], reverse=True)[:120]
    n_total = len(candidates)
    if n_total == 0:
        return {
            "precision": "float32", "starCount": 0, "isColor": is_color,
            "clippedPct": 0.0, "bleachedCorePct": 0.0, "darkRingPct": 0.0, "worstDarkRingDepth": 0.0,
            "colorFringePct": 0.0, "dominantFringe": "none", "meanHaloChroma": 0.0,
            "chromaBlotchPct": 0.0, "meanAzimChromaStd": 0.0,
            "nonPlanckianPct": 0.0, "magentaStarPct": 0.0, "greenStarPct": 0.0,
            "hardEdgePct": 0.0, "colorSamples": [], "worstStars": [],
        }

    clipped_cnt = bleached_cnt = dark_ring_cnt = fringe_cnt = blotch_cnt = non_planck_cnt = mag_cnt = grn_cnt = edge_cnt = 0
    worst_dark_depth = 0.0
    halo_chromas: List[float] = []
    azim_stds: List[float] = []
    fringe_counts: Dict[str, int] = {}
    color_samples: List[Dict[str, Any]] = []
    offenders: List[Dict[str, Any]] = []

    for st in candidates:
        cx, cy = st["x"], st["y"]
        fwhm = max(1.5, math.sqrt(st["fwhmX"] * st["fwhmY"]))
        max_r = max(10, min(18, int(round(fwhm * 3.8))))
        ix, iy = int(round(cx)), int(round(cy))
        if ix - max_r < 0 or ix + max_r >= w or iy - max_r < 0 or iy + max_r >= h:
            continue

        patch_l = lum[iy - max_r:iy + max_r + 1, ix - max_r:ix + max_r + 1]
        yy, xx = np.mgrid[-max_r:max_r + 1, -max_r:max_r + 1]
        rr = np.hypot(xx, yy)

        bg_ring = (rr >= max_r - 2.5) & (rr <= max_r)
        if not np.any(bg_ring):
            continue
        bg_vals = patch_l[bg_ring]
        local_bg = float(np.median(bg_vals))
        local_mad = max(float(np.median(np.abs(bg_vals - local_bg))) * 1.4826, 0.002)

        peak = float(np.max(patch_l[rr <= 2.2]))
        amp = peak - local_bg
        if amp < 0.03:
            continue

        # 1. Core clipping & bleaching
        core_mask = rr <= max(1.8, 0.7 * fwhm)
        clipped_px = int(np.count_nonzero(patch_l[core_mask] >= 0.985))
        is_clipped = clipped_px >= 2 or (peak >= 0.995)
        if is_clipped:
            clipped_cnt += 1

        # 2. Dark ringing moat (radius 1.4*fwhm .. 3.0*fwhm)
        moat_mask = (rr >= max(2.2, 1.3 * fwhm)) & (rr <= min(max_r - 2.5, 3.0 * fwhm))
        dark_depth = 0.0
        if np.any(moat_mask):
            p10_moat = float(np.percentile(patch_l[moat_mask], 10))
            dip = local_bg - p10_moat
            if dip > max(2.2 * local_mad, 0.012):
                dark_depth = dip / max(amp, 0.05)
                dark_ring_cnt += 1
                worst_dark_depth = max(worst_dark_depth, dark_depth)

        # 3. Hard cutout edge (steepest drop vs FWHM expectation)
        prof_l, prof_r, prof_g, prof_b = _radial_profile(chw, cx, cy, max_r=12)
        clean_l = [v if v is not None else local_bg for v in prof_l]
        max_drop = max((clean_l[i] - clean_l[i + 1] for i in range(min(6, len(clean_l) - 1))), default=0.0)
        edge_ratio = max_drop / max(amp, 0.05)
        is_hard_edge = edge_ratio > 0.62 and fwhm >= 2.2
        if is_hard_edge:
            edge_cnt += 1

        # 4-6. Color checks (halo fringe, azimuthal chroma blotch, Planckian locus)
        halo_sat = 0.0
        fringe_kind = "none"
        azim_std = 0.0
        if is_color:
            pr = chw[0, iy - max_r:iy + max_r + 1, ix - max_r:ix + max_r + 1]
            pg = chw[1, iy - max_r:iy + max_r + 1, ix - max_r:ix + max_r + 1]
            pb = chw[2, iy - max_r:iy + max_r + 1, ix - max_r:ix + max_r + 1]
            bg_r, bg_g, bg_b = float(np.median(pr[bg_ring])), float(np.median(pg[bg_ring])), float(np.median(pb[bg_ring]))

            # Star overall color (annulus 0.5*fwhm .. 1.6*fwhm to avoid saturated core)
            col_mask = (rr >= max(1.0, 0.5 * fwhm)) & (rr <= max(2.5, 1.5 * fwhm))
            if np.any(col_mask):
                sr = max(0.0, float(np.median(pr[col_mask])) - bg_r)
                sg = max(0.0, float(np.median(pg[col_mask])) - bg_g)
                sb = max(0.0, float(np.median(pb[col_mask])) - bg_b)
                norm = max(sr, sg, sb, 1e-6)
                sh, ss, sl = _rgb_to_hsl(sr / norm, sg / norm, sb / norm)
                non_pl = _is_non_planckian_hue(sh, ss)
                if non_pl:
                    non_planck_cnt += 1
                    if 275.0 <= sh <= 340.0:
                        mag_cnt += 1
                    else:
                        grn_cnt += 1
                color_samples.append({
                    "h": round(sh, 1), "s": round(ss, 3), "l": round(min(1.0, peak), 3),
                    "x": round(cx, 1), "y": round(cy, 1), "nonPlanckian": non_pl,
                })

            # Bleached core check: saturated white core while halo is strongly colored
            core_r, core_g, core_b = float(np.median(pr[core_mask])), float(np.median(pg[core_mask])), float(np.median(pb[core_mask]))
            _, core_s, core_l = _rgb_to_hsl(core_r, core_g, core_b)

            halo_mask = (rr >= max(2.0, 1.1 * fwhm)) & (rr <= min(max_r - 2.0, 2.6 * fwhm))
            if np.any(halo_mask):
                hr = np.clip(pr[halo_mask] - bg_r, 0.0, None)
                hg = np.clip(pg[halo_mask] - bg_g, 0.0, None)
                hb = np.clip(pb[halo_mask] - bg_b, 0.0, None)
                h_med_r, h_med_g, h_med_b = float(np.median(hr)), float(np.median(hg)), float(np.median(hb))
                h_peak = max(h_med_r, h_med_g, h_med_b)
                if h_peak > 0.015:
                    hh, hs, _ = _rgb_to_hsl(h_med_r / h_peak, h_med_g / h_peak, h_med_b / h_peak)
                    halo_sat = hs
                    halo_chromas.append(hs)
                    if is_clipped and core_l > 0.92 and core_s < 0.08 and hs > 0.35:
                        bleached_cnt += 1
                    if hs > 0.42:
                        fringe_kind = _classify_fringe_hue(hh)
                        if fringe_kind in ("purple", "magenta", "green", "cyan"):
                            fringe_cnt += 1
                            fringe_counts[fringe_kind] = fringe_counts.get(fringe_kind, 0) + 1

                # Azimuthal chroma blotch (6 angular sectors around halo)
                angles = np.arctan2(yy[halo_mask], xx[halo_mask])
                sec_rg: List[float] = []
                sec_bg: List[float] = []
                for sec in range(6):
                    a0 = -math.pi + sec * (math.pi / 3.0)
                    a1 = a0 + (math.pi / 3.0)
                    sm = (angles >= a0) & (angles < a1)
                    if np.count_nonzero(sm) >= 3:
                        mr, mg, mb = float(np.median(hr[sm])), float(np.median(hg[sm])), float(np.median(hb[sm]))
                        ml = max((mr + mg + mb) / 3.0, 0.01)
                        sec_rg.append((mr - mg) / ml)
                        sec_bg.append((mb - mg) / ml)
                if len(sec_rg) >= 4:
                    azim_std = float(math.hypot(np.std(sec_rg), np.std(sec_bg)))
                    azim_stds.append(azim_std)
                    if azim_std > 0.28:
                        blotch_cnt += 1

        # Classify primary defect severity for Worst-Offender Gallery
        scores = {
            "dark_ring": dark_depth * 3.5 if dark_depth > 0.0 else 0.0,
            "color_fringe": (halo_sat - 0.35) * 2.2 if fringe_kind in ("purple", "magenta", "green", "cyan") else 0.0,
            "chroma_blotch": (azim_std - 0.24) * 2.5 if azim_std > 0.28 else 0.0,
            "clipped_core": 0.45 + min(0.5, clipped_px * 0.06) if is_clipped else 0.0,
            "hard_edge": (edge_ratio - 0.55) * 2.0 if is_hard_edge else 0.0,
        }
        best_kind = max(scores, key=lambda k: scores[k])
        severity = scores[best_kind]
        if severity > 0.08:
            offenders.append({
                "kind": best_kind,
                "x": round(cx, 1),
                "y": round(cy, 1),
                "fwhm": round(fwhm, 2),
                "peak": round(peak, 4),
                "localBgL": round(local_bg, 4),
                "severity": round(min(1.0, severity), 3),
                "darkRingDepth": round(dark_depth, 4),
                "haloSat": round(halo_sat, 3),
                "fringeKind": fringe_kind,
                "azimChromaStd": round(azim_std, 3),
                "clippedPx": clipped_px,
                "edgeRatio": round(edge_ratio, 3),
                "radialL": [round(v, 4) if v is not None else round(local_bg, 4) for v in prof_l],
                "radialR": [round(v, 4) if v is not None else round(local_bg, 4) for v in (prof_r or prof_l)],
                "radialG": [round(v, 4) if v is not None else round(local_bg, 4) for v in (prof_g or prof_l)],
                "radialB": [round(v, 4) if v is not None else round(local_bg, 4) for v in (prof_b or prof_l)],
            })

    offenders.sort(key=lambda o: o["severity"], reverse=True)
    dom_fringe = max(fringe_counts, key=lambda k: fringe_counts[k]) if fringe_counts else "none"
    denom = float(max(1, n_total))
    return {
        "precision": "float32",
        "starCount": n_total,
        "isColor": is_color,
        "clippedPct": round(clipped_cnt * 100.0 / denom, 2),
        "bleachedCorePct": round(bleached_cnt * 100.0 / denom, 2),
        "darkRingPct": round(dark_ring_cnt * 100.0 / denom, 2),
        "worstDarkRingDepth": round(worst_dark_depth, 4),
        "colorFringePct": round(fringe_cnt * 100.0 / denom, 2),
        "dominantFringe": dom_fringe,
        "meanHaloChroma": round(float(np.mean(halo_chromas)), 4) if halo_chromas else 0.0,
        "chromaBlotchPct": round(blotch_cnt * 100.0 / denom, 2),
        "meanAzimChromaStd": round(float(np.mean(azim_stds)), 4) if azim_stds else 0.0,
        "nonPlanckianPct": round(non_planck_cnt * 100.0 / denom, 2),
        "magentaStarPct": round(mag_cnt * 100.0 / denom, 2),
        "greenStarPct": round(grn_cnt * 100.0 / denom, 2),
        "hardEdgePct": round(edge_cnt * 100.0 / denom, 2),
        "colorSamples": color_samples[:120],
        "worstStars": offenders[:6],
    }


def compute_psf(
    chw: np.ndarray,
    view_id: str,
    siril_stars: Optional[List[Dict[str, float]]] = None,
    resolution_arcsec: Optional[float] = None,
    psf_type: str = "moffat",
    max_stars: int = 500,
    radial_profiles: int = 5,
) -> Dict[str, Any]:
    c, h, w = chw.shape
    lum = (0.2126 * chw[0] + 0.7152 * chw[1] + 0.0722 * chw[2]) if c >= 3 else chw[0]
    stars = list(siril_stars) if siril_stars else _detect_stars_numpy(lum, max_stars=max_stars)
    detected_total = len(stars)
    stars = stars[:max_stars]

    # Partition into 5 classic tilt zones (TL, TR, BL, BR, Center)
    cx0, cx1 = w * 0.30, w * 0.70
    cy0, cy1 = h * 0.30, h * 0.70
    zones: Dict[str, List[Dict[str, float]]] = {"center": [], "tl": [], "tr": [], "bl": [], "br": []}
    for s in stars:
        x, y = s["x"], s["y"]
        if cx0 <= x <= cx1 and cy0 <= y <= cy1:
            zones["center"].append(s)
        elif x < w * 0.5 and y < h * 0.5:
            zones["tl"].append(s)
        elif x >= w * 0.5 and y < h * 0.5:
            zones["tr"].append(s)
        elif x < w * 0.5 and y >= h * 0.5:
            zones["bl"].append(s)
        else:
            zones["br"].append(s)

    brightest_out: List[Dict[str, Any]] = []
    for s in sorted(stars, key=lambda item: item["peak"], reverse=True)[: max(0, int(radial_profiles))]:
        pl, pr, pg, pb = _radial_profile(chw, s["x"], s["y"], max_r=12)
        entry: Dict[str, Any] = {
            "x": round(s["x"], 2),
            "y": round(s["y"], 2),
            "fwhmX": round(s["fwhmX"], 3),
            "fwhmY": round(s["fwhmY"], 3),
            "peak": round(s["peak"], 5),
            "background": round(s.get("background", 0.0), 5),
            "flux": round(s.get("flux", 0.0), 3),
            "beta": round(s.get("beta", 4.0), 3),
            "radialProfile": pl,
        }
        if pr is not None:
            entry["radialProfileR"] = pr
            entry["radialProfileG"] = pg
            entry["radialProfileB"] = pb
        brightest_out.append(entry)

    return {
        "viewId": view_id,
        "width": w,
        "height": h,
        "psfType": psf_type,
        "resolutionArcsecPerPx": resolution_arcsec,
        "detectedTotal": detected_total,
        "fittedCount": len(stars),
        "summary": _summarize_psf_zone(stars, resolution_arcsec),
        "zones": {k: _summarize_psf_zone(v, resolution_arcsec) for k, v in zones.items()},
        "brightestStars": brightest_out,
        "postProcessing": _audit_star_post_processing(chw, stars),
    }


def parse_wcs_from_header(
    header: Dict[str, Any],
    width: int,
    height: int,
    view_id: str,
    pix2radec_fn: Optional[Callable[[float, float], Optional[Tuple[float, float]]]] = None,
    radec2pix_fn: Optional[Callable[[float, float], Optional[Tuple[float, float]]]] = None,
    pixel_points: Optional[List[Dict[str, float]]] = None,
    celestial_points: Optional[List[Dict[str, float]]] = None,
) -> Dict[str, Any]:
    def _num(k: str) -> Optional[float]:
        v = header.get(k)
        if v is None:
            return None
        try:
            f = float(v)
            return f if math.isfinite(f) else None
        except Exception:
            return None

    crval1 = _num("CRVAL1")
    crval2 = _num("CRVAL2")
    cd11 = _num("CD1_1")
    cd12 = _num("CD1_2")
    cd21 = _num("CD2_1")
    cd22 = _num("CD2_2")
    cdelt1 = _num("CDELT1")
    cdelt2 = _num("CDELT2")
    pc11 = _num("PC1_1")
    pc12 = _num("PC1_2")
    pc21 = _num("PC2_1")
    pc22 = _num("PC2_2")

    has_matrix = (cd11 is not None and cd22 is not None) or (cdelt1 is not None and cdelt2 is not None)
    has_solution = crval1 is not None and crval2 is not None and has_matrix

    center = None
    if pix2radec_fn is not None:
        try:
            c_pt = pix2radec_fn(width * 0.5, height * 0.5)
            if c_pt is not None:
                center = {"ra": float(c_pt[0]), "dec": float(c_pt[1])}
                has_solution = True
        except Exception:
            pass

    if not has_solution:
        return {"viewId": view_id, "hasSolution": False, "width": width, "height": height}

    if cd11 is not None and cd22 is not None:
        a11, a12 = cd11, cd12 or 0.0
        a21, a22 = cd21 or 0.0, cd22
    else:
        d1, d2 = cdelt1 or 0.0, cdelt2 or 0.0
        a11 = d1 * (pc11 if pc11 is not None else 1.0)
        a12 = d1 * (pc12 if pc12 is not None else 0.0)
        a21 = d2 * (pc21 if pc21 is not None else 0.0)
        a22 = d2 * (pc22 if pc22 is not None else 1.0)

    scale_x = math.hypot(a11, a21)
    scale_y = math.hypot(a12, a22)
    scale_deg = 0.5 * (scale_x + scale_y)
    res_arcsec = scale_deg * 3600.0 if scale_deg > 0 else None
    det = a11 * a22 - a12 * a21
    flipped = det > 0
    rot_deg = math.degrees(math.atan2(a21, a11))

    if center is None and crval1 is not None and crval2 is not None:
        center = {"ra": crval1, "dec": crval2}

    out: Dict[str, Any] = {
        "viewId": view_id,
        "hasSolution": True,
        "width": width,
        "height": height,
        "referenceSystem": str(header.get("RADESYS") or header.get("EQUINOX") or "ICRS"),
        "resolutionArcsecPerPx": round(res_arcsec, 4) if res_arcsec is not None else None,
        "fovDeg": {
            "width": round(scale_x * width, 4),
            "height": round(scale_y * height, 4),
        },
        "rotationDeg": round(rot_deg, 2),
        "flipped": bool(flipped),
        "center": center,
    }

    if pixel_points and pix2radec_fn is not None:
        transformed = []
        for pt in pixel_points:
            res = pix2radec_fn(float(pt["x"]), float(pt["y"]))
            transformed.append({"x": pt["x"], "y": pt["y"], "raDeg": res[0] if res else None, "decDeg": res[1] if res else None})
        out["pixelToCelestial"] = transformed

    if celestial_points and radec2pix_fn is not None:
        transformed = []
        for pt in celestial_points:
            res = radec2pix_fn(float(pt["raDeg"]), float(pt["decDeg"]))
            transformed.append({"raDeg": pt["raDeg"], "decDeg": pt["decDeg"], "x": res[0] if res else None, "y": res[1] if res else None})
        out["celestialToPixel"] = transformed

    return out


# ---------------------------------------------------------------------------
# Multi-Scale CIE L*a*b* Noise/Dark-Pit Spectrum & 12-Sector Color Spectrum
# ---------------------------------------------------------------------------

_ASTRO_HUE_SECTORS = [
    (0, "0-30", "Red / Ha"),
    (1, "30-60", "Orange / Gold"),
    (2, "60-90", "Amber / Yellow"),
    (3, "90-120", "Yellow-Green"),
    (4, "120-150", "Green"),
    (5, "150-180", "Emerald / Teal"),
    (6, "180-210", "Cyan / OIII"),
    (7, "210-240", "Azure / Blue"),
    (8, "240-270", "Indigo"),
    (9, "270-300", "Violet / Purple"),
    (10, "300-330", "Magenta"),
    (11, "330-360", "Crimson-Rose"),
]


def load_reference_chw(path: str) -> np.ndarray:
    """Load a local display reference image (.jpg/.png/.tif/.webp) as float32 (C, H, W) top-down."""
    abs_path = os.path.abspath(os.path.expanduser(path))
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(f"Reference image not found: {abs_path}")
    if _PILImage is not None:
        with _PILImage.open(abs_path) as im:
            rgb = np.asarray(im.convert("RGB"), dtype=np.float32) * (1.0 / 255.0)
            return np.ascontiguousarray(np.transpose(rgb, (2, 0, 1)))
    raise RuntimeError("Pillow (PIL) is required to decode disk reference images on this runtime.")


def _b3_smooth_2d(plane: np.ndarray, step: int) -> np.ndarray:
    h, w = plane.shape
    s1 = step
    s2 = step * 2
    x = np.arange(w)
    xm2 = np.clip(x - s2, 0, w - 1)
    xm1 = np.clip(x - s1, 0, w - 1)
    xp1 = np.clip(x + s1, 0, w - 1)
    xp2 = np.clip(x + s2, 0, w - 1)
    tmp = (plane[:, xm2] + 4.0 * plane[:, xm1] + 6.0 * plane + 4.0 * plane[:, xp1] + plane[:, xp2]) * 0.0625
    y = np.arange(h)
    ym2 = np.clip(y - s2, 0, h - 1)
    ym1 = np.clip(y - s1, 0, h - 1)
    yp1 = np.clip(y + s1, 0, h - 1)
    yp2 = np.clip(y + s2, 0, h - 1)
    return (tmp[ym2, :] + 4.0 * tmp[ym1, :] + 6.0 * tmp + 4.0 * tmp[yp1, :] + tmp[yp2, :]) * 0.0625


def _srgb_to_lab_planes(rgb_chw: np.ndarray) -> Tuple[np.ndarray, Optional[np.ndarray], Optional[np.ndarray]]:
    c = rgb_chw.shape[0]
    def _lin(s: np.ndarray) -> np.ndarray:
        s = np.clip(s, 0.0, 1.0)
        return np.where(s <= 0.04045, s / 12.92, np.power((s + 0.055) / 1.055, 2.4))
    def _lab_f(t: np.ndarray) -> np.ndarray:
        return np.where(t > 0.0088564516, np.cbrt(np.maximum(t, 0.0)), 7.787037037 * t + 16.0 / 116.0)
    if c >= 3:
        r = _lin(rgb_chw[0])
        g = _lin(rgb_chw[1])
        b = _lin(rgb_chw[2])
        Y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b
        fy = _lab_f(Y)
        L = (116.0 * fy - 16.0).astype(np.float32)
        X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
        Z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883
        a = (500.0 * (_lab_f(X) - fy)).astype(np.float32)
        bb = (200.0 * (fy - _lab_f(Z))).astype(np.float32)
        return L, a, bb
    Y = _lin(rgb_chw[0])
    L = (116.0 * _lab_f(Y) - 16.0).astype(np.float32)
    return L, None, None


def _analyze_noise_spectrum_patch(
    sub_chw: np.ndarray,
    is_linear: bool,
    stf_params: Optional[Tuple[float, float, float]] = None,
) -> List[Dict[str, Any]]:
    c, ph, pw = sub_chw.shape
    is_color = c >= 3
    sub = np.clip(np.nan_to_num(sub_chw, nan=0.0, posinf=1.0, neginf=0.0), 0.0, 1.0)
    if is_linear and stf_params is not None:
        c0, m, c1 = stf_params
        sub = _mtf(np.clip((sub - c0) / max(1e-7, c1 - c0), 0.0, 1.0), m)

    l0, a0, b0 = _srgb_to_lab_planes(sub)
    l1 = _b3_smooth_2d(l0, 1)
    l2 = _b3_smooth_2d(l1, 3)

    diff_sp = l0 - l2
    med_sp = float(np.median(diff_sp))
    sig_sp = max(0.8, float(np.median(np.abs(diff_sp - med_sp))) * 1.4826)
    star_core = (diff_sp > (med_sp + max(3.5, 4.0 * sig_sp))) | (l0 > 88.0)
    star_dil = star_core.copy()
    for dy in (-2, -1, 0, 1, 2):
        for dx in (-2, -1, 0, 1, 2):
            if dy == 0 and dx == 0:
                continue
            ys_src = slice(max(0, -dy), ph - max(0, dy))
            xs_src = slice(max(0, -dx), pw - max(0, dx))
            ys_dst = slice(max(0, dy), ph - max(0, -dy))
            xs_dst = slice(max(0, dx), pw - max(0, -dx))
            star_dil[ys_dst, xs_dst] |= star_core[ys_src, xs_src]

    l_clean = np.where(star_core, l2, l0)
    cl1 = _b3_smooth_2d(l_clean, 1)
    cl2 = _b3_smooth_2d(cl1, 3)
    l3 = _b3_smooth_2d(cl2, 10)
    l4 = _b3_smooth_2d(l3, 24)

    a1 = a2 = a3 = a4 = b1 = b2 = b3 = b4 = None
    if is_color and a0 is not None and b0 is not None:
        a1 = _b3_smooth_2d(a0, 1)
        a2 = _b3_smooth_2d(a1, 3)
        b1 = _b3_smooth_2d(b0, 1)
        b2 = _b3_smooth_2d(b1, 3)
        ac = np.where(star_dil, a2, a0)
        bc = np.where(star_dil, b2, b0)
        ca2 = _b3_smooth_2d(_b3_smooth_2d(ac, 1), 3)
        cb2 = _b3_smooth_2d(_b3_smooth_2d(bc, 1), 3)
        a3 = _b3_smooth_2d(ca2, 10)
        a4 = _b3_smooth_2d(a3, 24)
        b3 = _b3_smooth_2d(cb2, 10)
        b4 = _b3_smooth_2d(b3, 24)

    specs = [
        ("hf", "1-3px", "Fine grain", l0 - l1, (a0 - a1, b0 - b1) if a1 is not None and b1 is not None else None, 4),
        ("shf", "4-12px", "Micro-texture", l1 - l2, (a1 - a2, b1 - b2) if a2 is not None and b2 is not None else None, 8),
        ("mf", "16-48px", "Mid-scale mottle / dark-pits", cl2 - l3, (a2 - a3, b2 - b3) if a3 is not None and b3 is not None else None, 22),
        ("lf", ">64px", "Large-scale gradient", l3 - l4, (a3 - a4, b3 - b4) if a4 is not None and b4 is not None else None, 36),
    ]

    bands: List[Dict[str, Any]] = []
    for key, scale, label, dl_plane, ch_pair, margin in specs:
        mrg = min(min(pw, ph) // 4, margin)
        keep = ~star_dil[mrg:ph - mrg, mrg:pw - mrg]
        dl = dl_plane[mrg:ph - mrg, mrg:pw - mrg][keep]
        if dl.size < 16:
            dl = dl_plane[mrg:ph - mrg, mrg:pw - mrg].ravel()
        luma_de = round(float(np.median(np.abs(dl))) * 1.4826, 4)
        neg = -dl[dl < 0.0]
        dark_dip_p90 = round(float(np.percentile(neg, 90)), 4) if neg.size >= 16 else 0.0
        skewness = 0.0
        dark_pit_frac_pct = 0.0
        if dl.size >= 16:
            mu = float(np.mean(dl))
            d = dl - mu
            std_l = float(np.sqrt(np.mean(d * d)))
            if std_l > 1e-6:
                skewness = round(float(np.mean(d * d * d) / (std_l ** 3)), 3)
            pit_thresh = -max(0.4, 2.0 * luma_de)
            dark_pit_frac_pct = round(float(np.count_nonzero(dl < pit_thresh) * 100.0 / dl.size), 2)
        if ch_pair is not None:
            da = ch_pair[0][mrg:ph - mrg, mrg:pw - mrg][keep]
            db = ch_pair[1][mrg:ph - mrg, mrg:pw - mrg][keep]
            if da.size < 16:
                da = ch_pair[0][mrg:ph - mrg, mrg:pw - mrg].ravel()
                db = ch_pair[1][mrg:ph - mrg, mrg:pw - mrg].ravel()
            chroma_de = round(float(np.median(np.hypot(da, db))) * 1.4826, 4)
        else:
            chroma_de = 0.0
        total_de = round(math.hypot(luma_de, chroma_de), 4)
        bands.append({
            "key": key,
            "scale": scale,
            "label": label,
            "lumaDeltaE": luma_de,
            "chromaDeltaE": chroma_de,
            "totalDeltaE": total_de,
            "darkDipP90": dark_dip_p90,
            "skewness": skewness,
            "darkPitFractionPct": dark_pit_frac_pct,
        })
    return bands


def compute_noise_spectrum(
    chw: np.ndarray,
    view_id: str,
    rect: Optional[Sequence[int]] = None,
    baseline_chw: Optional[np.ndarray] = None,
    baseline_view_id: Optional[str] = None,
) -> Dict[str, Any]:
    """4-scale CIE L*a*b* A Trous wavelet spatial spectrum with optional baseline retention & over-smoothing audit."""
    c, h, w = chw.shape
    is_color = c >= 3
    if baseline_chw is not None and (baseline_chw.shape[1] != h or baseline_chw.shape[2] != w):
        raise ValueError(
            f"Baseline dimensions ({baseline_chw.shape[2]}x{baseline_chw.shape[1]}) do not match target ({w}x{h})"
        )
    if rect is not None and len(rect) == 4:
        x0 = max(0, min(w - 1, int(round(rect[0]))))
        y0 = max(0, min(h - 1, int(round(rect[1]))))
        x1 = max(x0 + 1, min(w, int(round(rect[2]))))
        y1 = max(y0 + 1, min(h, int(round(rect[3]))))
        region_source = "roi"
    else:
        region_source = "auto"
        if w > 420 or h > 420:
            mx, my = int(w * 0.08), int(h * 0.08)
            tw = min(384, max(128, (w - 2 * mx) // 3))
            th = min(384, max(128, (h - 2 * my) // 3))
            ref_plane = chw[1] if is_color else chw[0]
            best_score = 1e18
            x0, y0 = mx, my
            for gy in range(3):
                cy = my + int(((h - 2 * my - th) * gy) / 2)
                for gx in range(3):
                    cx = mx + int(((w - 2 * mx - tw) * gx) / 2)
                    patch = ref_plane[cy:cy + th:2, cx:cx + tw:2]
                    med_t = float(np.median(patch))
                    mad_t = float(np.median(np.abs(patch - med_t))) * 1.4826
                    score = med_t + 2.0 * mad_t
                    if med_t > 1e-5 and score < best_score:
                        best_score = score
                        x0, y0 = cx, cy
            x1, y1 = x0 + tw, y0 + th
        else:
            x0, y0, x1, y1 = 0, 0, w, h

    pw, ph = x1 - x0, y1 - y0
    if pw > 512 or ph > 512:
        cxm, cym = (x0 + x1) // 2, (y0 + y1) // 2
        pw, ph = min(512, pw), min(512, ph)
        x0 = max(0, cxm - pw // 2)
        y0 = max(0, cym - ph // 2)
        x1, y1 = x0 + pw, y0 + ph

    if pw < 32 or ph < 32:
        raise ValueError(f"Patch too small for noise_spectrum ({pw}x{ph})")

    cal_src = baseline_chw if baseline_chw is not None else chw
    ref_g = cal_src[1] if cal_src.shape[0] >= 3 else cal_src[0]
    step_g = max(1, int(math.sqrt((h * w) / 100_000.0)))
    g_med = float(np.median(ref_g[::step_g, ::step_g]))
    is_linear = g_med < 0.08
    stf_params = _stf_params_for_plane(ref_g, target_bg=0.22, shadows_clip=-2.8) if is_linear else None

    bands = _analyze_noise_spectrum_patch(chw[:, y0:y1, x0:x1], is_linear, stf_params)

    hf_l = bands[0]["lumaDeltaE"]
    mf_l = bands[2]["lumaDeltaE"]
    mf_c = bands[2]["chromaDeltaE"]
    mf_to_hf = round(mf_l / max(0.15, hf_l), 3)
    chroma_to_luma_mf = round(mf_c / max(0.15, mf_l), 3)
    over_smoothed = hf_l < 0.35 and (mf_l > 0.75 or bands[1]["lumaDeltaE"] > 0.6)
    dark_pit_risk = (mf_l > 1.35 and mf_to_hf > 1.15) or bands[2]["darkDipP90"] > 2.8
    chroma_blotch_risk = is_color and mf_c > 1.4 and chroma_to_luma_mf > 1.1

    warnings: List[str] = []
    retention: Optional[Dict[str, Any]] = None
    if baseline_chw is not None:
        base_bands = _analyze_noise_spectrum_patch(baseline_chw[:, y0:y1, x0:x1], is_linear, stf_params)
        ret_bands: List[Dict[str, Any]] = []
        for bb, cb in zip(base_bands, bands):
            l_ret = round(cb["lumaDeltaE"] / max(0.05, bb["lumaDeltaE"]), 3)
            c_ret = round(cb["chromaDeltaE"] / max(0.05, bb["chromaDeltaE"]), 3) if is_color else 1.0
            ret_bands.append({
                "key": cb["key"],
                "scale": cb["scale"],
                "baselineLumaDeltaE": bb["lumaDeltaE"],
                "candidateLumaDeltaE": cb["lumaDeltaE"],
                "lumaRetentionRatio": l_ret,
                "chromaRetentionRatio": c_ret,
                "deltaPct": round((l_ret - 1.0) * 100.0, 1),
            })
        tex_drop_pct = round((1.0 - ret_bands[1]["lumaRetentionRatio"]) * 100.0, 1)
        hf_red_pct = round((1.0 - ret_bands[0]["lumaRetentionRatio"]) * 100.0, 1)
        over_smooth_ret = tex_drop_pct > 35.0
        if over_smooth_ret:
            over_smoothed = True
            warnings.append(
                f"Over-smoothing alert: 4-12px micro-texture dropped by {tex_drop_pct}% (>35% threshold) relative to '{baseline_view_id or 'baseline'}'"
            )
        retention = {
            "baselineViewId": baseline_view_id or "baseline",
            "hfNoiseReductionPct": hf_red_pct,
            "textureDropPct": tex_drop_pct,
            "midPitChangePct": ret_bands[2]["deltaPct"],
            "overSmoothingAlert": over_smooth_ret,
            "bands": ret_bands,
        }

    verdict = "balanced"
    if dark_pit_risk:
        verdict = "mottled-dark-pits"
        warnings.append(f"Elevated 16-48px mid-scale dark-pit/mottle energy (lumaDeltaE={mf_l}, mf/hf={mf_to_hf}, darkDipP90={bands[2]['darkDipP90']})")
    if over_smoothed:
        if verdict == "balanced":
            verdict = "over-smoothed"
        if not (retention and retention["overSmoothingAlert"]):
            warnings.append(f"Possible plastic/waxy over-smoothing: 1-3px grain ({hf_l}) suppressed far below mid-scale energy ({mf_l})")
    if chroma_blotch_risk:
        if verdict == "balanced":
            verdict = "chroma-blotchy"
        warnings.append(f"Mid-scale 16-48px chrominance blotches detected (chromaDeltaE={mf_c})")
    if verdict == "balanced" and hf_l > 2.4:
        verdict = "noisy"
        warnings.append(f"High 1-3px fine luminance noise (lumaDeltaE={hf_l})")

    out_ns: Dict[str, Any] = {
        "viewId": view_id,
        "regionSource": region_source,
        "sampleRect": [x0, y0, x1, y1],
        "isColor": is_color,
        "inputAssumedLinear": is_linear,
        "bands": bands,
        "mfToHfRatio": mf_to_hf,
        "chromaToLumaMf": chroma_to_luma_mf,
        "darkPitRisk": dark_pit_risk,
        "overSmoothedRisk": over_smoothed,
        "chromaBlotchRisk": chroma_blotch_risk,
        "verdict": verdict,
        "warnings": warnings,
    }
    if retention is not None:
        out_ns["retention"] = retention
    return out_ns


def _analyze_color_spectrum_chw(
    chw: np.ndarray,
    rect: Optional[Sequence[int]] = None,
    include_background: bool = False,
    target_samples: int = 120_000,
) -> Dict[str, Any]:
    c, h, w = chw.shape
    if c < 3:
        raise ValueError("color_spectrum requires a 3-channel RGB image")
    if rect is not None and len(rect) == 4:
        x0 = max(0, min(w - 1, int(round(rect[0]))))
        y0 = max(0, min(h - 1, int(round(rect[1]))))
        x1 = max(x0 + 1, min(w, int(round(rect[2]))))
        y1 = max(y0 + 1, min(h, int(round(rect[3]))))
    else:
        x0, y0, x1, y1 = 0, 0, w, h

    stride = max(1, int(math.sqrt(((x1 - x0) * (y1 - y0)) / max(1000, int(target_samples)))))
    sub = np.clip(chw[:3, y0:y1:stride, x0:x1:stride].astype(np.float32, copy=False), 0.0, 1.0)
    gh, gw = int(sub.shape[1]), int(sub.shape[2])
    r2d, g2d, b2d = sub[0], sub[1], sub[2]
    r, g, b = r2d.ravel(), g2d.ravel(), b2d.ravel()
    n_total = int(r.size)
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    bg_med = float(np.median(lum)) if n_total else 0.0
    bg_mad = float(np.median(np.abs(lum - bg_med))) * 1.4826 if n_total else 0.0
    sig_cut = 0.0 if include_background else min(0.45, bg_med + max(1.2 * bg_mad, 0.025))

    # Full 2D HSL + Lab for hue discontinuity, Muddy-Chroma Index, and C*(L*) washout curve
    mx2 = np.maximum(np.maximum(r2d, g2d), b2d)
    mn2 = np.minimum(np.minimum(r2d, g2d), b2d)
    l_hsl2 = 0.5 * (mx2 + mn2)
    d2 = mx2 - mn2
    s_hsl2 = np.where(d2 <= 1e-6, 0.0, np.where(l_hsl2 > 0.5, d2 / np.maximum(1e-6, 2.0 - mx2 - mn2), d2 / np.maximum(1e-6, mx2 + mn2)))
    hue2 = np.zeros_like(mx2)
    nz2 = d2 > 1e-6
    rm2 = nz2 & (mx2 == r2d)
    gm2 = nz2 & (~rm2) & (mx2 == g2d)
    bm2 = nz2 & (~rm2) & (~gm2)
    hue2[rm2] = (((g2d[rm2] - b2d[rm2]) / d2[rm2]) % 6.0) * 60.0
    hue2[gm2] = (((b2d[gm2] - r2d[gm2]) / d2[gm2]) + 2.0) * 60.0
    hue2[bm2] = (((r2d[bm2] - g2d[bm2]) / d2[bm2]) + 4.0) * 60.0
    hue2 = np.mod(hue2, 360.0)

    L2, a2, bb2 = _srgb_to_lab_planes(sub)
    C2 = np.hypot(a2, bb2) if (a2 is not None and bb2 is not None) else np.zeros_like(L2)

    lum2 = 0.2126 * r2d + 0.7152 * g2d + 0.0722 * b2d
    sig_mask2 = lum2 >= sig_cut
    sig_total = int(np.count_nonzero(sig_mask2))

    # Hue discontinuity / color-mask banding rate (∇h°)
    cf2 = sig_mask2 & (s_hsl2 >= 0.15) & (l_hsl2 >= 0.10) & (l_hsl2 <= 0.90)
    dh_list: List[np.ndarray] = []
    if gw > 1:
        pm_h = cf2[:, :-1] & cf2[:, 1:]
        if np.any(pm_h):
            dh_h = np.abs(hue2[:, 1:][pm_h] - hue2[:, :-1][pm_h])
            dh_list.append(np.minimum(dh_h, 360.0 - dh_h))
    if gh > 1:
        pm_v = cf2[:-1, :] & cf2[1:, :]
        if np.any(pm_v):
            dh_v = np.abs(hue2[1:, :][pm_v] - hue2[:-1, :][pm_v])
            dh_list.append(np.minimum(dh_v, 360.0 - dh_v))
    if dh_list:
        all_dh = np.concatenate(dh_list)
        hue_discontinuity_pct = round(float(np.count_nonzero(all_dh > 35.0) * 100.0 / all_dh.size), 2)
        p95_hue_step_deg = round(float(np.percentile(all_dh, 95)), 2) if all_dh.size >= 16 else 0.0
    else:
        hue_discontinuity_pct = 0.0
        p95_hue_step_deg = 0.0

    hue = hue2[sig_mask2]
    s_hsl = s_hsl2[sig_mask2]
    l_hsl = l_hsl2[sig_mask2]
    L_sig = L2[sig_mask2]
    C_sig = C2[sig_mask2]

    # Muddy-Chroma Index: mid-dark L* [15..45] in murky yellow-brown/olive/gray-green [25..155 deg], low purity
    md_mask = (L_sig >= 15.0) & (L_sig <= 45.0)
    md_total = int(np.count_nonzero(md_mask))
    muddy_cnt = int(np.count_nonzero(md_mask & (hue >= 25.0) & (hue <= 155.0) & (s_hsl >= 0.06) & (s_hsl <= 0.42) & (C_sig < 28.0)))
    muddy_idx_pct = round((muddy_cnt * 100.0) / md_total, 2) if md_total > 0 else 0.0

    # Highlight Washout Curve C*(L*)
    l_buckets = [("0-15", 0, 15), ("15-30", 15, 30), ("30-50", 30, 50), ("50-70", 50, 70), ("70-85", 70, 85), ("85-100", 85, 101)]
    chroma_curve: List[Dict[str, Any]] = []
    for rng_l, lo, hi in l_buckets:
        bm = (L_sig >= lo) & (L_sig < hi)
        cnt_b = int(np.count_nonzero(bm))
        chroma_curve.append({
            "rangeL": rng_l,
            "pixelPct": round((cnt_b * 100.0) / sig_total, 2) if sig_total > 0 else 0.0,
            "medianC": round(float(np.median(C_sig[bm])), 2) if cnt_b > 0 else 0.0,
            "medianSat": round(float(np.median(s_hsl[bm])), 3) if cnt_b > 0 else 0.0,
        })
    mid_c = max(chroma_curve[2]["medianC"], chroma_curve[3]["medianC"])
    hi_bucket = chroma_curve[4] if chroma_curve[4]["pixelPct"] >= 0.5 else (chroma_curve[5] if chroma_curve[5]["pixelPct"] >= 0.5 else None)
    highlight_washout_ratio = round(hi_bucket["medianC"] / mid_c, 3) if (hi_bucket and mid_c >= 6.0) else None

    chrom_mask = s_hsl >= 0.10
    chrom_total = int(np.count_nonzero(chrom_mask))
    achrom_total = sig_total - chrom_total
    hi_mask = l_hsl >= 0.78
    hi_total = int(np.count_nonzero(hi_mask))
    hi_bleach = int(np.count_nonzero(hi_mask & (s_hsl < 0.12)))

    bins = np.clip((hue[chrom_mask] // 30.0).astype(np.int32), 0, 11)
    c_sat = s_hsl[chrom_mask]
    c_lum = l_hsl[chrom_mask]

    sectors: List[Dict[str, Any]] = []
    empty_hues: List[str] = []
    for idx, rng_str, name in _ASTRO_HUE_SECTORS:
        bm = bins == idx
        cnt = int(np.count_nonzero(bm))
        pct = round((cnt * 100.0) / chrom_total, 2) if chrom_total > 0 else 0.0
        m_sat = round(float(np.median(c_sat[bm])), 3) if cnt > 0 else 0.0
        m_lum = round(float(np.median(c_lum[bm])), 3) if cnt > 0 else 0.0
        if pct < 0.5:
            empty_hues.append(f"{name} ({rng_str} deg)")
        sectors.append({
            "index": idx,
            "rangeDeg": rng_str,
            "name": name,
            "pixelPct": pct,
            "medianSat": m_sat,
            "medianLum": m_lum,
        })

    color_warnings: List[str] = []
    if muddy_idx_pct > 18.0:
        color_warnings.append(f"Elevated Muddy-Chroma Index ({muddy_idx_pct}% of mid-dark L* 15-45 pixels sit in murky low-purity yellow-brown/olive)")
    if highlight_washout_ratio is not None and highlight_washout_ratio < 0.55 and hi_bucket is not None:
        color_warnings.append(f"Highlight chroma washout: bright ridges (L* {hi_bucket['rangeL']}) retain only {round(highlight_washout_ratio * 100)}% of midtone C*")
    if hue_discontinuity_pct > 8.0:
        color_warnings.append(f"Hue discontinuity/banding detected ({hue_discontinuity_pct}% of chromatic edges jump >35 deg; p95 step={p95_hue_step_deg} deg)")

    dom = [f"{s['name']} ({s['pixelPct']}%)" for s in sorted(sectors, key=lambda x: x["pixelPct"], reverse=True)[:3] if s["pixelPct"] >= 1.0]
    return {
        "rect": [x0, y0, x1, y1],
        "samples": n_total,
        "signalSamples": sig_total,
        "signalThresholdLum": round(sig_cut, 4),
        "chromaticPctOfSignal": round((chrom_total * 100.0) / sig_total, 2) if sig_total > 0 else 0.0,
        "achromaticPctOfSignal": round((achrom_total * 100.0) / sig_total, 2) if sig_total > 0 else 0.0,
        "highlightBleachPct": round((hi_bleach * 100.0) / hi_total, 2) if hi_total > 0 else 0.0,
        "muddyChromaIndexPct": muddy_idx_pct,
        "highlightWashoutRatio": highlight_washout_ratio,
        "hueDiscontinuityPct": hue_discontinuity_pct,
        "p95HueStepDeg": p95_hue_step_deg,
        "overallMedianSat": round(float(np.median(s_hsl)), 3) if sig_total > 0 else 0.0,
        "overallMedianLum": round(float(np.median(l_hsl)), 3) if sig_total > 0 else 0.0,
        "dominantHues": dom,
        "emptyHues": empty_hues,
        "chromaByLuminance": chroma_curve,
        "warnings": color_warnings,
        "sectors": sectors,
    }


def compute_color_spectrum(
    chw: np.ndarray,
    view_id: str,
    rect: Optional[Sequence[int]] = None,
    reference_path: Optional[str] = None,
    include_background: bool = False,
    target_samples: int = 120_000,
) -> Dict[str, Any]:
    """12-sector astro hue/saturation/lightness spectrum + perceptual colorimetry with optional disk reference diff."""
    primary = _analyze_color_spectrum_chw(chw, rect=rect, include_background=include_background, target_samples=target_samples)
    out: Dict[str, Any] = {"viewId": view_id, **primary}
    if reference_path:
        ref_chw = load_reference_chw(reference_path)
        ref_spec = _analyze_color_spectrum_chw(ref_chw, rect=None, include_background=include_background, target_samples=target_samples)
        diff_sectors: List[Dict[str, Any]] = []
        l1 = 0.0
        for a, b in zip(primary["sectors"], ref_spec["sectors"]):
            dp = round(a["pixelPct"] - b["pixelPct"], 2)
            ds = round(a["medianSat"] - b["medianSat"], 3)
            dl = round(a["medianLum"] - b["medianLum"], 3)
            l1 += abs(dp)
            diff_sectors.append({
                "rangeDeg": a["rangeDeg"],
                "name": a["name"],
                "viewPct": a["pixelPct"],
                "refPct": b["pixelPct"],
                "deltaPct": dp,
                "viewSat": a["medianSat"],
                "refSat": b["medianSat"],
                "deltaSat": ds,
                "viewLum": a["medianLum"],
                "refLum": b["medianLum"],
                "deltaLum": dl,
            })
        missing = [f"{s['name']} ({s['deltaPct']}%)" for s in sorted(diff_sectors, key=lambda x: x["deltaPct"])[:3] if s["deltaPct"] <= -2.0]
        excess = [f"{s['name']} (+{s['deltaPct']}%)" for s in sorted(diff_sectors, key=lambda x: x["deltaPct"], reverse=True)[:3] if s["deltaPct"] >= 2.0]
        out["reference"] = {
            "path": os.path.abspath(os.path.expanduser(reference_path)),
            "width": int(ref_chw.shape[2]),
            "height": int(ref_chw.shape[1]),
            "overallMedianSat": ref_spec["overallMedianSat"],
            "overallMedianLum": ref_spec["overallMedianLum"],
            "muddyChromaIndexPct": ref_spec["muddyChromaIndexPct"],
            "dominantHues": ref_spec["dominantHues"],
            "sectors": ref_spec["sectors"],
        }
        out["diff"] = {
            "l1DistancePct": round(l1, 2),
            "saturationDelta": round(primary["overallMedianSat"] - ref_spec["overallMedianSat"], 3),
            "luminanceDelta": round(primary["overallMedianLum"] - ref_spec["overallMedianLum"], 3),
            "muddyDeltaPct": round(primary["muddyChromaIndexPct"] - ref_spec["muddyChromaIndexPct"], 2),
            "topMissingHues": missing,
            "topExcessHues": excess,
            "sectors": diff_sectors,
        }
    return out


# ---------------------------------------------------------------------------
# 3. Pairwise Diff Audit (SNR gain vs SSIM, Dark Ringing, Cross-Channel Truth Corr)
# ---------------------------------------------------------------------------

def _lum_2d(chw: np.ndarray) -> np.ndarray:
    c = chw.shape[0]
    if c >= 3:
        r = np.clip(np.nan_to_num(chw[0], nan=0.0), 0.0, 1.0)
        g = np.clip(np.nan_to_num(chw[1], nan=0.0), 0.0, 1.0)
        b = np.clip(np.nan_to_num(chw[2], nan=0.0), 0.0, 1.0)
        return (0.2126 * r + 0.7152 * g + 0.0722 * b).astype(np.float32)
    return np.clip(np.nan_to_num(chw[0], nan=0.0), 0.0, 1.0).astype(np.float32)


def _sobel_mag_2d(L: np.ndarray) -> np.ndarray:
    p = np.pad(L, 1, mode="edge")
    gx = -p[:-2, :-2] + p[:-2, 2:] - 2.0 * p[1:-1, :-2] + 2.0 * p[1:-1, 2:] - p[2:, :-2] + p[2:, 2:]
    gy = -p[:-2, :-2] - 2.0 * p[:-2, 1:-1] - p[:-2, 2:] + p[2:, :-2] + 2.0 * p[2:, 1:-1] + p[2:, 2:]
    return (0.25 * np.hypot(gx, gy)).astype(np.float32)


def _box_blur_2d(img: np.ndarray, r: int) -> np.ndarray:
    r = max(1, int(r))
    k = 2 * r + 1
    p = np.pad(img.astype(np.float64), ((0, 0), (r, r)), mode="edge")
    cs = np.cumsum(np.pad(p, ((0, 0), (1, 0))), axis=1)
    h_blur = (cs[:, k:] - cs[:, :-k]) / float(k)
    p2 = np.pad(h_blur, ((r, r), (0, 0)), mode="edge")
    cs2 = np.cumsum(np.pad(p2, ((1, 0), (0, 0))), axis=0)
    return ((cs2[k:, :] - cs2[:-k, :]) / float(k)).astype(np.float32)


def compute_diff_audit(
    base_chw: np.ndarray,
    cand_chw: np.ndarray,
    base_id: str,
    cand_id: str,
    rect: Optional[Sequence[int]] = None,
    truth_chw: Optional[np.ndarray] = None,
    truth_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Pairwise denoise/sharpen fidelity audit: background SNR gain (dB), nebula SSIM, dark ringing & truth correlation."""
    _, h, w = base_chw.shape
    if cand_chw.shape[1] != h or cand_chw.shape[2] != w:
        raise ValueError(f"Candidate dimensions ({cand_chw.shape[2]}x{cand_chw.shape[1]}) do not match baseline ({w}x{h})")
    if rect is not None and len(rect) == 4:
        x0 = max(0, min(w - 1, int(round(rect[0]))))
        y0 = max(0, min(h - 1, int(round(rect[1]))))
        x1 = max(x0 + 1, min(w, int(round(rect[2]))))
        y1 = max(y0 + 1, min(h, int(round(rect[3]))))
    else:
        x0, y0, x1, y1 = 0, 0, w, h

    stride = max(1, int(math.ceil(max(x1 - x0, y1 - y0) / 1024.0)))
    Lb = _lum_2d(base_chw[:, y0:y1:stride, x0:x1:stride])
    Lc = _lum_2d(cand_chw[:, y0:y1:stride, x0:x1:stride])
    gh, gw = int(Lb.shape[0]), int(Lb.shape[1])

    bg_med = float(np.median(Lb))
    bg_mad = max(1e-6, float(np.median(np.abs(Lb - bg_med))) * 1.4826)
    bg_cut = bg_med + 1.5 * bg_mad
    neb_cut = bg_med + 2.5 * bg_mad

    b_sm = _b3_smooth_2d(Lb, 1)
    c_sm = _b3_smooth_2d(Lc, 1)
    bg_mask = Lb[2:-2, 2:-2] <= bg_cut
    neb_mask = (Lb[2:-2, 2:-2] >= neb_cut) & (Lb[2:-2, 2:-2] < 0.95)
    bg_cnt = int(np.count_nonzero(bg_mask))
    neb_cnt = int(np.count_nonzero(neb_mask))

    hf_b = float(np.median(np.abs(Lb[2:-2, 2:-2][bg_mask] - b_sm[2:-2, 2:-2][bg_mask]))) * 1.4826 if bg_cnt >= 16 else 0.0
    hf_c = float(np.median(np.abs(Lc[2:-2, 2:-2][bg_mask] - c_sm[2:-2, 2:-2][bg_mask]))) * 1.4826 if bg_cnt >= 16 else 0.0
    snr_gain_db = round(20.0 * math.log10(hf_b / max(1e-7, hf_c)), 2) if hf_b > 1e-7 else 0.0

    g_b = _sobel_mag_2d(Lb)
    g_c = _sobel_mag_2d(Lc)
    sel_neb = neb_mask if neb_cnt > 64 else (Lb[2:-2, 2:-2] < 0.95)
    med_gb = float(np.median(g_b[2:-2, 2:-2][sel_neb])) if np.any(sel_neb) else 0.0
    med_gc = float(np.median(g_c[2:-2, 2:-2][sel_neb])) if np.any(sel_neb) else 0.0
    grad_ret = round(med_gc / med_gb, 3) if med_gb > 1e-7 else 1.0

    # Local 8x8 tile SSIM across nebula tiles
    th8, tw8 = (gh // 8) * 8, (gw // 8) * 8
    neb_ssim = 1.0
    if th8 >= 8 and tw8 >= 8:
        tb = Lb[:th8, :tw8].reshape(th8 // 8, 8, tw8 // 8, 8).transpose(0, 2, 1, 3).reshape(-1, 64)
        tc = Lc[:th8, :tw8].reshape(th8 // 8, 8, tw8 // 8, 8).transpose(0, 2, 1, 3).reshape(-1, 64)
        keep_t = (np.count_nonzero(tb >= neb_cut, axis=1) >= 12) if neb_cnt > 64 else np.ones(tb.shape[0], dtype=bool)
        if np.any(keep_t):
            tb, tc = tb[keep_t], tc[keep_t]
            mb, mc = np.mean(tb, axis=1), np.mean(tc, axis=1)
            db, dc = tb - mb[:, None], tc - mc[:, None]
            vb = np.sum(db * db, axis=1) / 63.0
            vc = np.sum(dc * dc, axis=1) / 63.0
            cov = np.sum(db * dc, axis=1) / 63.0
            c1, c2 = 0.0001, 0.0009
            ssim_vals = ((2.0 * mb * mc + c1) * (2.0 * cov + c2)) / ((mb * mb + mc * mc + c1) * (vb + vc + c2))
            neb_ssim = round(float(np.clip(np.mean(ssim_vals), 0.0, 1.0)), 4)

    # Dark Ringing Index around strong edges / stars (radius 3px outer dark side)
    edge_thresh = max(0.015, float(np.percentile(g_b, 97)))
    dip_thresh = -max(0.008, 1.8 * bg_mad)
    edge_pts = g_b[6:-6, 6:-6] >= edge_thresh
    diff_L = Lc - Lb
    halo_tot = 0
    halo_neg = 0
    neg_dips: List[np.ndarray] = []
    for dx, dy in ((3, 0), (-3, 0), (0, 3), (0, -3), (3, 3), (-3, 3), (3, -3), (-3, -3)):
        ys_o = slice(6 + dy, gh - 6 + dy)
        xs_o = slice(6 + dx, gw - 6 + dx)
        dark_side = edge_pts & (Lb[ys_o, xs_o] < (Lb[6:-6, 6:-6] - 0.01))
        cnt_d = int(np.count_nonzero(dark_side))
        if cnt_d == 0:
            continue
        halo_tot += cnt_d
        dv = diff_L[ys_o, xs_o][dark_side]
        halo_neg += int(np.count_nonzero(dv < dip_thresh))
        neg_part = -dv[dv < 0.0]
        if neg_part.size:
            neg_dips.append(neg_part)
    neg_trough_pct = round(100.0 * halo_neg / halo_tot, 2) if halo_tot > 0 else 0.0
    p90_dip = round(float(np.percentile(np.concatenate(neg_dips), 90)), 5) if neg_dips and sum(x.size for x in neg_dips) >= 16 else 0.0
    ring_risk = "high" if (neg_trough_pct > 18.0 or p90_dip > max(0.035, 5.0 * bg_mad)) else (
        "moderate" if (neg_trough_pct > 8.0 or p90_dip > max(0.018, 3.0 * bg_mad)) else "low"
    )

    # Optional cross-channel texture authenticity vs high-SNR truth (e.g. Ha)
    truth_obj: Optional[Dict[str, Any]] = None
    hall_risk = False
    if truth_chw is not None and truth_chw.shape[1] == h and truth_chw.shape[2] == w:
        Lt = _lum_2d(truth_chw[:, y0:y1:stride, x0:x1:stride])
        g_t = _sobel_mag_2d(Lt)
        g_d = _sobel_mag_2d(diff_L)
        vb = g_b[2:-2, 2:-2][sel_neb]
        vc = g_c[2:-2, 2:-2][sel_neb]
        vt = g_t[2:-2, 2:-2][sel_neb]
        vd = g_d[2:-2, 2:-2][sel_neb]
        def _pcorr(a: np.ndarray, b: np.ndarray) -> float:
            if a.size < 16:
                return 0.0
            da, db = a - np.mean(a), b - np.mean(b)
            den = float(np.sqrt(np.sum(da * da) * np.sum(db * db)))
            return float(np.clip(np.sum(da * db) / den, -1.0, 1.0)) if den > 1e-12 else 0.0
        bc, cc, ac = _pcorr(vb, vt), _pcorr(vc, vt), _pcorr(vd, vt)
        hall_risk = (grad_ret > 1.15) and (ac < 0.12 or cc < bc - 0.08)
        truth_obj = {
            "truthViewId": truth_id or "truth",
            "baseCorr": round(bc, 4),
            "candCorr": round(cc, 4),
            "corrDelta": round(cc - bc, 4),
            "addedDetailTruthCorr": round(ac, 4),
            "hallucinationRisk": hall_risk,
        }

    score = 50.0 + max(-20.0, min(30.0, snr_gain_db * 4.5))
    if neb_ssim < 0.92:
        score -= (0.92 - neb_ssim) * 180.0
    if grad_ret < 0.65:
        score -= (0.65 - grad_ret) * 90.0
    if ring_risk == "high":
        score -= 28.0
    elif ring_risk == "moderate":
        score -= 12.0
    if hall_risk:
        score -= 25.0
    score = round(max(0.0, min(100.0, score)), 1)

    warnings: List[str] = []
    verdict = "improved"
    if hall_risk:
        verdict = "hallucinated-detail"
        warnings.append(f"Sharpened detail has weak correlation with truth channel '{truth_id or 'truth'}'")
    elif ring_risk == "high":
        verdict = "ringing-degraded"
        warnings.append(f"Dark ringing moats detected around bright edges ({neg_trough_pct}% trough rate, p90Dip={p90_dip})")
    elif grad_ret < 0.65 or neb_ssim < 0.85:
        verdict = "over-smoothed"
        warnings.append(f"Nebula texture fidelity degraded (SSIM={neb_ssim}, gradRetention={grad_ret})")
    elif snr_gain_db < 0.3 and abs(grad_ret - 1.0) < 0.03:
        verdict = "neutral"

    out: Dict[str, Any] = {
        "viewId": cand_id,
        "baselineViewId": base_id,
        "precision": "float32_numpy",
        "rect": [x0, y0, x1, y1],
        "analysisSize": [gw, gh],
        "bgPixelCount": bg_cnt,
        "nebulaPixelCount": neb_cnt,
        "bgHfNoiseBase": round(hf_b, 6),
        "bgHfNoiseCand": round(hf_c, 6),
        "bgSnrGainDb": snr_gain_db,
        "nebulaSsim": neb_ssim,
        "nebulaGradRetention": grad_ret,
        "paretoScore": score,
        "darkRinging": {
            "sampledEdgeHaloPx": halo_tot,
            "negativeTroughFractionPct": neg_trough_pct,
            "p90NegativeDip": p90_dip,
            "ringingRisk": ring_risk,
        },
        "verdict": verdict,
        "warnings": warnings,
    }
    if truth_obj is not None:
        out["truthCorrelation"] = truth_obj
    return out


# ---------------------------------------------------------------------------
# 4. Robust Channel Linear Regression (PCS continuum subtraction & HDR scale)
# ---------------------------------------------------------------------------

def compute_channel_regression(
    target_chw: np.ndarray,
    ref_chw: np.ndarray,
    target_id: str,
    ref_id: str,
    mode: str = "pcs_continuum",
    rect: Optional[Sequence[int]] = None,
    target_samples: int = 120_000,
) -> Dict[str, Any]:
    """Theil-Sen + Huber IRLS robust channel regression for PCS continuum subtraction & HDR scaling."""
    _, h, w = target_chw.shape
    if ref_chw.shape[1] != h or ref_chw.shape[2] != w:
        raise ValueError(f"referenceViewId dimensions ({ref_chw.shape[2]}x{ref_chw.shape[1]}) do not match target ({w}x{h})")
    if rect is not None and len(rect) == 4:
        x0 = max(0, min(w - 1, int(round(rect[0]))))
        y0 = max(0, min(h - 1, int(round(rect[1]))))
        x1 = max(x0 + 1, min(w, int(round(rect[2]))))
        y1 = max(y0 + 1, min(h, int(round(rect[3]))))
    else:
        x0, y0, x1, y1 = 0, 0, w, h

    stride = max(1, int(math.sqrt(((x1 - x0) * (y1 - y0)) / max(1000, int(target_samples)))))
    x_all = _lum_2d(ref_chw[:, y0:y1:stride, x0:x1:stride]).ravel().astype(np.float64)
    y_all = _lum_2d(target_chw[:, y0:y1:stride, x0:x1:stride]).ravel().astype(np.float64)
    is_pcs = (mode == "pcs_continuum")

    x_med = float(np.median(x_all))
    y_med = float(np.median(y_all))
    mad_x = max(1e-7, float(np.median(np.abs(x_all - x_med))) * 1.4826)
    mad_y = max(1e-7, float(np.median(np.abs(y_all - y_med))) * 1.4826)

    lo_x = x_med + (1.5 if is_pcs else 2.5) * mad_x
    lo_y = y_med + (-3.0 if is_pcs else 2.5) * mad_y
    mask = (x_all >= lo_x) & (x_all <= 0.78) & (y_all >= lo_y) & (y_all <= 0.78)
    if np.count_nonzero(mask) < 40:
        mask = (x_all <= 0.85) & (y_all <= 0.85)
    xs = x_all[mask] - x_med
    ys = y_all[mask] - y_med
    ns = int(xs.size)

    # Theil-Sen median-of-slopes seed
    slopes: List[float] = []
    if ns >= 4:
        step_p = max(1, ns // 60)
        idx = np.arange(0, ns, step_p)[:65]
        for a_i in range(len(idx)):
            dx_p = xs[idx[a_i + 1:]] - xs[idx[a_i]]
            dy_p = ys[idx[a_i + 1:]] - ys[idx[a_i]]
            ok = np.abs(dx_p) > 2.0 * mad_x
            if np.any(ok):
                sl = dy_p[ok] / dx_p[ok]
                valid = sl[(sl > 0.0) & (sl < 100.0) & np.isfinite(sl)]
                if valid.size:
                    slopes.extend(valid.tolist())
    k = float(np.percentile(slopes, 35 if is_pcs else 50)) if slopes else 1.0
    b = 0.0
    res_mad = mad_y
    for _ in range(12):
        if ns < 4:
            break
        res = ys - (k * xs + b)
        res_mad = max(1e-7, float(np.median(np.abs(res))) * 1.4826)
        delta = 1.345 * res_mad
        w_arr = np.ones(ns, dtype=np.float64)
        if is_pcs:
            hi = res > 1.8 * res_mad
            w_arr[hi] = (0.35 * res_mad) / np.maximum(1e-9, (res[hi] ** 2) / res_mad)
            lo = (~hi) & (np.abs(res) > delta)
            w_arr[lo] = delta / np.abs(res[lo])
        else:
            big = np.abs(res) > delta
            w_arr[big] = delta / np.abs(res[big])
        sw = float(np.sum(w_arr))
        swx = float(np.sum(w_arr * xs))
        swy = float(np.sum(w_arr * ys))
        swxx = float(np.sum(w_arr * xs * xs))
        swxy = float(np.sum(w_arr * xs * ys))
        det = sw * swxx - swx * swx
        if det > 1e-18:
            nk = (sw * swxy - swx * swy) / det
            nb = (swy - nk * swx) / sw
            if math.isfinite(nk) and math.isfinite(nb):
                k, b = nk, nb

    b_abs = (y_med + b) - k * x_med
    inliers = np.abs(ys - (k * xs + b)) <= 3.0 * res_mad
    in_cnt = int(np.count_nonzero(inliers))
    if in_cnt >= 8:
        yi = ys[inliers]
        ri = yi - (k * xs[inliers] + b)
        ss_tot = float(np.sum((yi - np.mean(yi)) ** 2))
        ss_res = float(np.sum(ri * ri))
        r2 = float(np.clip(1.0 - ss_res / ss_tot, 0.0, 1.0)) if ss_tot > 1e-18 else 0.0
    else:
        r2 = 0.0

    def _eval_neg(kt: float) -> float:
        sub = (y_all - y_med) - kt * (x_all - x_med)
        return round(float(np.count_nonzero(sub < -2.5 * mad_y) * 100.0 / max(1, x_all.size)), 2)

    pred_neg = _eval_neg(k)
    over_sub = is_pcs and pred_neg > 1.5
    pm_expr = (
        f"$T - {k:.4f} * ({ref_id} - med({ref_id}))"
        if is_pcs
        else f"{k:.5f} * {ref_id} {'+' if b_abs >= 0 else '-'} {abs(b_abs):.6f}"
    )
    warnings: List[str] = []
    if r2 < 0.70:
        warnings.append(f"Moderate/low inlier linear fit R^2={r2:.3f}; verify both views are linear & registered")
    if over_sub:
        warnings.append(f"Predicted PCS dark-ring over-subtraction on {pred_neg}% of pixels; try k*0.92 ({k*0.92:.4f})")

    return {
        "viewId": target_id,
        "referenceViewId": ref_id,
        "mode": mode,
        "precision": "float32_numpy",
        "rect": [x0, y0, x1, y1],
        "totalSamples": int(x_all.size),
        "fitSampleCount": ns,
        "inlierCount": in_cnt,
        "slopeK": round(k, 5),
        "interceptB": round(b_abs, 6),
        "r2": round(r2, 4),
        "residualMad": round(res_mad, 6),
        "targetSkyMedian": round(y_med, 6),
        "referenceSkyMedian": round(x_med, 6),
        "predictedNegClipPct": pred_neg,
        "overSubtractionRisk": over_sub,
        "pixelMathExpression": pm_expr,
        "sensitivity": [{"factor": f, "k": round(k * f, 5), "predictedNegClipPct": _eval_neg(k * f)} for f in (0.85, 0.92, 1.0, 1.08)],
        "warnings": warnings,
    }


# ---------------------------------------------------------------------------
# 5. Linear Trail (Radon) & Extended Bright-Star Halo (15-120px) Scanner
# ---------------------------------------------------------------------------

def compute_artifact_scan(
    chw: np.ndarray,
    view_id: str,
    max_trails: int = 8,
    trail_snr_threshold: float = 6.0,
    max_halo_stars: int = 8,
    max_halo_radius_px: int = 120,
) -> Dict[str, Any]:
    """Scan for residual satellite/airplane linear trails (Radon) and extended 15-120px optical star halos."""
    full_lum = _lum_2d(chw)
    H, W = int(full_lum.shape[0]), int(full_lum.shape[1])

    # Part A: Fast Radon satellite trail detector on <=640px working grid
    max_work = 640
    scale = max_work / float(max(W, H)) if max(W, H) > max_work else 1.0
    ww, wh = max(32, int(round(W * scale))), max(32, int(round(H * scale)))
    sx, sy = W / float(ww), H / float(wh)
    yi = np.clip((np.arange(wh, dtype=np.float32) + 0.5) * sy, 0, H - 1).astype(np.int32)
    xi = np.clip((np.arange(ww, dtype=np.float32) + 0.5) * sx, 0, W - 1).astype(np.int32)
    work = full_lum[yi[:, None], xi[None, :]]

    bg_env = _box_blur_2d(work, 5)
    hp = work - bg_env
    hp_med = float(np.median(hp))
    hp_sig = max(1e-6, float(np.median(np.abs(hp - hp_med))) * 1.4826)
    hp_z = np.clip((hp - hp_med) / hp_sig, -3.0, 3.5).astype(np.float32)

    max_rho = int(math.ceil(math.hypot(ww, wh)))
    num_rho = 2 * max_rho + 1
    min_len = max(32, int(min(ww, wh) * 0.35))
    cx, cy = ww * 0.5, wh * 0.5
    yy, xx = np.mgrid[2:wh - 2, 2:ww - 2]
    dx_g = (xx - cx).ravel()
    dy_g = (yy - cy).ravel()
    vals_g = hp_z[2:wh - 2, 2:ww - 2].ravel()

    raw_cands: List[Dict[str, Any]] = []
    for th in range(0, 180, 1):
        rad = math.radians(th)
        ct, st = math.cos(rad), math.sin(rad)
        r_idx = np.rint(dx_g * ct + dy_g * st).astype(np.int32) + max_rho
        valid = (r_idx >= 0) & (r_idx < num_rho)
        ri_v = r_idx[valid]
        rho_sum = np.bincount(ri_v, weights=vals_g[valid], minlength=num_rho)
        rho_cnt = np.bincount(ri_v, minlength=num_rho)

        s3 = rho_sum[1:-1] + 0.5 * rho_sum[:-2] + 0.5 * rho_sum[2:]
        c3 = rho_cnt[1:-1] + 0.5 * rho_cnt[:-2] + 0.5 * rho_cnt[2:]
        local_peak = (rho_sum[1:-1] >= rho_sum[:-2]) & (rho_sum[1:-1] >= rho_sum[2:])
        snr_arr = np.where((rho_cnt[1:-1] >= min_len) & local_peak, s3 / np.sqrt(np.maximum(1.0, c3)), 0.0)
        hits = np.flatnonzero(snr_arr >= trail_snr_threshold)
        if hits.size == 0:
            continue
        for h_i in hits:
            ri = int(h_i) + 1
            snr = float(snr_arr[h_i])
            rho_val = float(ri - max_rho)
            dir_x, dir_y = -st, ct
            p0x, p0y = cx + rho_val * ct, cy + rho_val * st
            ts = np.arange(-max_rho, max_rho + 1, dtype=np.float64)
            pxs = np.rint(p0x + ts * dir_x).astype(np.int32)
            pys = np.rint(p0y + ts * dir_y).astype(np.int32)
            inb = (pxs >= 2) & (pxs < ww - 2) & (pys >= 2) & (pys < wh - 2)
            if np.count_nonzero(inb) < 24:
                continue
            ts_in, px_in, py_in = ts[inb], pxs[inb], pys[inb]
            line_v = hp_z[py_in, px_in]
            n_seg = line_v.size // 10
            if n_seg < 3:
                continue
            seg_means = line_v[:n_seg * 10].reshape(n_seg, 10).mean(axis=1)
            pos_segs = np.flatnonzero(seg_means > 0.65)
            cont = float(pos_segs.size) / float(n_seg)
            if cont < 0.60 or pos_segs.size == 0:
                continue
            t0 = float(ts_in[pos_segs[0] * 10])
            t1 = float(ts_in[min(ts_in.size - 1, (pos_segs[-1] + 1) * 10 - 1)])
            fx0 = max(0.0, min(W - 1.0, (p0x + t0 * dir_x) * sx))
            fy0 = max(0.0, min(H - 1.0, (p0y + t0 * dir_y) * sy))
            fx1 = max(0.0, min(W - 1.0, (p0x + t1 * dir_x) * sx))
            fy1 = max(0.0, min(H - 1.0, (p0y + t1 * dir_y) * sy))
            length_px = math.hypot(fx1 - fx0, fy1 - fy0)
            if length_px < min(W, H) * 0.30:
                continue
            raw_cands.append({
                "th": th, "rho": rho_val, "snr": snr, "cont": cont,
                "x0": fx0, "y0": fy0, "x1": fx1, "y1": fy1, "len": length_px,
            })

    raw_cands.sort(key=lambda c: c["snr"] * c["cont"], reverse=True)
    trails: List[Dict[str, Any]] = []
    kept_raw: List[Dict[str, Any]] = []
    for c in raw_cands:
        if len(trails) >= max_trails:
            break
        dup = False
        for k in kept_raw:
            dth = abs(c["th"] - k["th"])
            if dth > 90:
                dth = 180 - dth
            dr = abs(c["rho"] + k["rho"]) if abs(c["th"] - k["th"]) > 90 else abs(c["rho"] - k["rho"])
            if dth <= 14 and dr <= 28.0:
                dup = True
                break
        if not dup:
            kept_raw.append(c)
            conf = min(1.0, (c["snr"] / max(1.0, trail_snr_threshold * 1.5)) * c["cont"])
            trails.append({
                "x0": round(c["x0"], 1), "y0": round(c["y0"], 1),
                "x1": round(c["x1"], 1), "y1": round(c["y1"], 1),
                "angleDeg": c["th"], "lengthPx": round(c["len"], 1),
                "snr": round(c["snr"], 2), "continuity": round(c["cont"], 3),
                "confidence": round(conf, 3),
            })

    # Part B: Extended Bright-Star Halo Overflow (15..max_halo_radius_px)
    halo_r = max(30, min(int(max_halo_radius_px), max(30, min(W, H) // 4)))
    step_s = max(1, int(math.sqrt((W * H) / 60_000.0)))
    sky_sub = full_lum[::step_s, ::step_s]
    sky_med = float(np.median(sky_sub))
    sky_sig = max(1e-6, float(np.median(np.abs(sky_sub - sky_med))) * 1.4826)
    peak_cut = min(0.85, sky_med + max(0.18, 25.0 * sky_sig))

    pad_b = min(halo_r // 2, 24)
    cand_y, cand_x = np.nonzero(full_lum[pad_b:H - pad_b, pad_b:W - pad_b] >= peak_cut)
    cand_y = cand_y + pad_b
    cand_x = cand_x + pad_b
    peaks = sorted(
        [(float(full_lum[int(y), int(x)]), int(x), int(y)) for y, x in zip(cand_y, cand_x)],
        reverse=True,
    )
    top_stars: List[Tuple[int, int, float]] = []
    min_sep = max(25.0, halo_r * 0.45)
    for pk, x, y in peaks:
        if len(top_stars) >= max_halo_stars:
            break
        if any(math.hypot(x - ox, y - oy) < min_sep for ox, oy, _ in top_stars):
            continue
        top_stars.append((x, y, pk))

    halo_stars: List[Dict[str, Any]] = []
    n_bins = halo_r // 2
    for sx_i, sy_i, pk in top_stars:
        r_med = [sky_med] * (n_bins + 1)
        for b in range(1, n_bins + 1):
            rad = b * 2.0
            n_ang = max(16, min(72, int(2.0 * math.pi * rad)))
            angs = np.linspace(0.0, 2.0 * math.pi, n_ang, endpoint=False)
            pxs = np.rint(sx_i + rad * np.cos(angs)).astype(np.int32)
            pys = np.rint(sy_i + rad * np.sin(angs)).astype(np.int32)
            ok = (pxs >= 0) & (pxs < W) & (pys >= 0) & (pys < H)
            if np.count_nonzero(ok) >= 8:
                r_med[b] = float(np.median(full_lum[pys[ok], pxs[ok]]))
        bg_start = max(10, int(n_bins * 0.85))
        loc_bg = float(np.median(r_med[bg_start:]))
        w6 = max(1e-6, r_med[3] - loc_bg)
        w12 = max(1e-6, r_med[6] - loc_bg)
        alpha = max(2.2, min(4.5, math.log(w6 / w12) / math.log(2.0)))
        best_bin, ext_bin, max_ex, max_wr = 0, 0, 0.0, 1.0
        for b in range(8, bg_start):
            rad = b * 2.0
            ex = r_med[b] - loc_bg
            exp_w = w12 * ((12.0 / rad) ** alpha)
            wr = ex / max(exp_w, sky_sig * 0.5)
            if ex > max(0.008, 3.0 * sky_sig) and wr > 2.2:
                ext_bin = b
                if ex > max_ex:
                    max_ex, max_wr, best_bin = ex, wr, b
        if ext_bin >= 8 and best_bin >= 8:
            c_sig = max_ex / sky_sig
            sev = "high" if (c_sig > 12.0 or max_ex > 0.04) else ("moderate" if c_sig > 5.0 else "mild")
            halo_stars.append({
                "x": sx_i, "y": sy_i, "peak": round(pk, 4),
                "haloRadiusPx": ext_bin * 2, "outerPeakRadiusPx": best_bin * 2,
                "haloExcessAboveBg": round(max_ex, 5), "haloContrastSigma": round(c_sig, 2),
                "wingExcessRatio": round(max_wr, 2), "severity": sev,
            })

    warnings: List[str] = []
    if trails:
        warnings.append(f"Detected {len(trails)} linear satellite/airplane trail(s); endpoints ready for repair mask generation")
    if halo_stars:
        warnings.append(f"Detected {len(halo_stars)} bright star(s) with extended 15-{halo_r}px optical/filter halo overflow")
    verdict = "trails-and-halos" if (trails and halo_stars) else (
        "trails-detected" if trails else ("halos-detected" if halo_stars else "clean")
    )
    return {
        "viewId": view_id,
        "precision": "float32_numpy",
        "width": W,
        "height": H,
        "trailCount": len(trails),
        "haloStarCount": len(halo_stars),
        "trails": trails,
        "haloStars": halo_stars,
        "verdict": verdict,
        "warnings": warnings,
    }


# ---------------------------------------------------------------------------
# Offline CSV Astronomical Catalog Field Query & Annotated Overlay (Siril / SASpro)
# ---------------------------------------------------------------------------

def _discover_csv_catalog_files() -> List[Dict[str, Any]]:
    """Discover installed offline astronomical CSV catalogs (Siril & PixInsight distributions)."""
    found: Dict[str, Dict[str, Any]] = {}
    siril_dirs = [
        os.environ.get("BIFROST_CATALOG_DIR", "").strip(),
        "/Applications/Siril.app/Contents/Resources/share/siril/catalogue",
        "/usr/share/siril/catalogue",
        "/usr/local/share/siril/catalogue",
        r"C:\Program Files\Siril\share\siril\catalogue",
    ]
    siril_map = [
        ("messier.csv", "Messier", "Messier Deep-Sky Catalog (Siril CSV)"),
        ("ngc.csv", "NGC", "New General Catalogue (Siril CSV)"),
        ("ic.csv", "IC", "Index Catalogue (Siril CSV)"),
        ("ldn.csv", "LDN", "Lynds Dark Nebulae (Siril CSV)"),
        ("sh2.csv", "Sh2", "Sharpless H II Regions (Siril CSV)"),
        ("stars.csv", "Stars", "Named Bright Stars (Siril CSV)"),
    ]
    for d in siril_dirs:
        if not d or not os.path.isdir(d):
            continue
        for fname, cid, title in siril_map:
            fp = os.path.join(d, fname)
            if cid.lower() not in found and os.path.isfile(fp):
                found[cid.lower()] = {"id": cid, "title": title, "source": "siril_csv", "path": fp}

    pi_dirs = [
        "/Applications/PixInsight/include/pjsr/astrometry",
        "/opt/PixInsight/include/pjsr/astrometry",
        r"C:\Program Files\PixInsight\include\pjsr\astrometry",
    ]
    for d in pi_dirs:
        if not os.path.isdir(d):
            continue
        for fname, cid, title in [
            ("Messier.csv", "Messier", "Messier Deep-Sky Catalog (PI CSV)"),
            ("NGC-IC.csv", "NGC-IC", "NGC/IC Catalog (PI CSV)"),
        ]:
            fp = os.path.join(d, fname)
            if cid.lower() not in found and os.path.isfile(fp):
                found[cid.lower()] = {"id": cid, "title": title, "source": "pi_csv", "path": fp}
    return list(found.values())


def _ang_sep_deg(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    a1, d1, a2, d2 = math.radians(ra1), math.radians(dec1), math.radians(ra2), math.radians(dec2)
    s1 = math.sin((d2 - d1) * 0.5)
    s2 = math.sin((a2 - a1) * 0.5)
    h = s1 * s1 + math.cos(d1) * math.cos(d2) * s2 * s2
    return math.degrees(2.0 * math.asin(min(1.0, math.sqrt(max(0.0, h)))))


def query_field_objects_csv(
    chw: Optional[np.ndarray],
    view_id: str,
    width: int,
    height: int,
    pix2radec_fn: Optional[Callable[[float, float], Optional[Tuple[float, float]]]] = None,
    radec2pix_fn: Optional[Callable[[float, float], Optional[Tuple[float, float]]]] = None,
    list_catalogs: bool = False,
    catalogs: Optional[Sequence[str]] = None,
    include_stars: bool = False,
    max_magnitude: Optional[float] = None,
    min_diameter_arcmin: Optional[float] = None,
    max_objects: int = 80,
    margin_px: float = 0.0,
    render_annotated_path: Optional[str] = None,
    stf: str = "auto",
    max_edge: int = 2000,
    quality: int = 92,
) -> Dict[str, Any]:
    """Query local offline astronomical CSV catalogs against a solved image WCS."""
    import csv

    available = _discover_csv_catalog_files()
    defaults = [c["id"] for c in available if c["id"].lower() != "stars"]
    if list_catalogs:
        return {
            "catalogCount": len(available),
            "defaultDeepSkyCatalogs": defaults,
            "catalogs": [{k: v for k, v in c.items() if k != "path"} for c in available],
        }

    if pix2radec_fn is None or radec2pix_fn is None:
        raise RuntimeError(f"View '{view_id}' has no astrometric WCS solution. Plate-solve first.")

    center = pix2radec_fn(width * 0.5, height * 0.5)
    corners = [
        pix2radec_fn(0.0, 0.0),
        pix2radec_fn(float(width - 1), 0.0),
        pix2radec_fn(0.0, float(height - 1)),
        pix2radec_fn(float(width - 1), float(height - 1)),
    ]
    if center is None or any(c is None for c in corners):
        raise RuntimeError(f"WCS projection failed on view '{view_id}'.")
    c_ra, c_dec = float(center[0]), float(center[1])
    max_corner = max(_ang_sep_deg(c_ra, c_dec, float(c[0]), float(c[1])) for c in corners if c is not None)
    step_pt = pix2radec_fn(width * 0.5 + 10.0, height * 0.5)
    arcsec_per_px = (_ang_sep_deg(c_ra, c_dec, float(step_pt[0]), float(step_pt[1])) * 3600.0 / 10.0) if step_pt else 1.0
    search_radius = min(45.0, max_corner * 1.15 + 0.15)
    fov_w = _ang_sep_deg(float(corners[0][0]), float(corners[0][1]), float(corners[1][0]), float(corners[1][1]))  # type: ignore[index]
    fov_h = _ang_sep_deg(float(corners[0][0]), float(corners[0][1]), float(corners[2][0]), float(corners[2][1]))  # type: ignore[index]

    by_lower = {c["id"].lower(): c for c in available}
    requested = list(catalogs) if catalogs else (list(defaults) + (["Stars"] if include_stars and "stars" in by_lower else []))
    queried: List[str] = []
    unknown: List[str] = []
    raw_objects: List[Dict[str, Any]] = []

    for req in requested:
        meta = by_lower.get(str(req).strip().lower())
        if meta is None:
            unknown.append(str(req))
            continue
        queried.append(meta["id"])
        try:
            with open(meta["path"], "r", encoding="utf-8", errors="replace") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    lc = {str(k).strip().lower(): (str(v).strip() if v is not None else "") for k, v in row.items() if k}
                    ra_s = lc.get("ra") or lc.get("alpha") or ""
                    dec_s = lc.get("dec") or lc.get("delta") or ""
                    try:
                        ra_v, dec_v = float(ra_s), float(dec_s)
                    except ValueError:
                        continue
                    if abs(dec_v - c_dec) > search_radius + 4.0:
                        continue
                    diam_s = lc.get("diameter") or ""
                    try:
                        diam = max(0.0, float(diam_s)) if diam_s else 0.0
                    except ValueError:
                        diam = 0.0
                    if _ang_sep_deg(c_ra, c_dec, ra_v, dec_v) > search_radius + (diam / 120.0):
                        continue
                    mag_s = lc.get("mag") or lc.get("magnitude") or ""
                    try:
                        mag: Optional[float] = float(mag_s) if mag_s else None
                    except ValueError:
                        mag = None
                    if max_magnitude is not None and mag is not None and mag > max_magnitude:
                        continue
                    if min_diameter_arcmin is not None and diam < min_diameter_arcmin:
                        continue
                    pix = radec2pix_fn(ra_v, dec_v)
                    if pix is None or not (math.isfinite(pix[0]) and math.isfinite(pix[1])):
                        continue
                    px, py = float(pix[0]), float(pix[1])
                    rad_px = ((diam * 60.0) / arcsec_per_px * 0.5) if (diam > 0 and arcsec_per_px > 0) else 0.0
                    in_frame = (-margin_px <= px <= width + margin_px) and (-margin_px <= py <= height + margin_px)
                    overlaps = (px + rad_px >= 0 and px - rad_px <= width and py + rad_px >= 0 and py - rad_px <= height)
                    if not in_frame and not overlaps:
                        continue
                    oid = lc.get("name") or lc.get("id") or ""
                    common = lc.get("common name") or lc.get("alias") or ""
                    if common and "/" in common:
                        common = common.split("/")[0].strip()
                    dc = math.hypot(px - width * 0.5, py - height * 0.5)
                    raw_objects.append({
                        "id": oid,
                        "name": f"{oid} ({common})" if common and common.lower() != oid.lower() else oid,
                        "commonName": common or None,
                        "catalog": meta["id"],
                        "type": lc.get("type") or None,
                        "raDeg": round(ra_v, 6),
                        "decDeg": round(dec_v, 6),
                        "x": round(px, 1),
                        "y": round(py, 1),
                        "normX": round(px / max(1, width), 4),
                        "normY": round(py / max(1, height), 4),
                        "radiusPx": round(rad_px, 1),
                        "distanceFromCenterPx": round(dc, 1),
                        "diameterArcmin": round(diam, 2),
                        "magnitude": round(mag, 2) if mag is not None else None,
                        "inFrame": in_frame,
                        "overlapsFrame": overlaps,
                    })
        except OSError:
            continue

    prio = {"messier": 1, "ngc": 2, "ngc-ic": 2, "ic": 3, "sh2": 4, "ldn": 5, "stars": 20}
    raw_objects.sort(key=lambda o: (not o["inFrame"], prio.get(o["catalog"].lower(), 50), -o["diameterArcmin"], o["distanceFromCenterPx"]))
    total_found = len(raw_objects)
    objects = raw_objects[: max(1, min(500, int(max_objects)))]

    counts: Dict[str, int] = {}
    for o in objects:
        counts[o["catalog"]] = counts.get(o["catalog"], 0) + 1

    annotated = None
    if render_annotated_path and chw is not None:
        rgb8, _crop, _mode = apply_stf_to_uint8(chw, stf=stf, rect=None, max_edge=max_edge)
        bh, bw = int(rgb8.shape[0]), int(rgb8.shape[1])
        sx, sy = bw / float(max(1, width)), bh / float(max(1, height))
        drawn = 0
        if _PILImage is not None and _PILImageDraw is not None:
            im = _PILImage.fromarray(rgb8, mode="RGB")
            draw = _PILImageDraw.Draw(im)
            placed: List[Tuple[int, int, int, int]] = []
            for o in objects:
                if not o["inFrame"]:
                    continue
                px, py = o["x"] * sx, o["y"] * sy
                r_px = o["radiusPx"] * sx
                cat_l = o["catalog"].lower()
                col = (232, 197, 107) if cat_l in ("messier", "ngc", "ic", "ngc-ic") else (
                    (255, 138, 128) if cat_l == "sh2" else ((165, 180, 252) if cat_l == "ldn" else (103, 232, 249))
                )
                if 8 <= r_px <= max(bw, bh) * 0.45:
                    draw.ellipse([px - r_px, py - r_px, px + r_px, py + r_px], outline=col, width=2)
                else:
                    draw.line([px - 7, py, px - 3, py], fill=col, width=2)
                    draw.line([px + 3, py, px + 7, py], fill=col, width=2)
                    draw.line([px, py - 7, px, py - 3], fill=col, width=2)
                    draw.line([px, py + 3, px, py + 7], fill=col, width=2)
                lbl = o["id"]
                tw_txt, th_txt = max(32, len(lbl) * 7 + 8), 16
                off = int(r_px + 5) if (8 <= r_px <= max(bw, bh) * 0.35) else 10
                lx = max(3, min(bw - tw_txt - 3, int(px + off)))
                ly = max(3, min(bh - th_txt - 3, int(py - th_txt // 2)))
                if not any(lx < b[2] and lx + tw_txt > b[0] and ly < b[3] and ly + th_txt > b[1] for b in placed):
                    placed.append((lx - 2, ly - 2, lx + tw_txt + 2, ly + th_txt + 2))
                    draw.rectangle([lx, ly, lx + tw_txt, ly + th_txt], fill=(12, 16, 24))
                    draw.text((lx + 4, ly + 2), lbl, fill=col)
                    drawn += 1
            rgb8 = np.asarray(im, dtype=np.uint8)
        os.makedirs(os.path.dirname(os.path.abspath(render_annotated_path)) or ".", exist_ok=True)
        write_encoded_image(rgb8, render_annotated_path, quality=quality)
        annotated = {"path": render_annotated_path, "width": bw, "height": bh, "labeledCount": drawn}

    return {
        "viewId": view_id,
        "width": width,
        "height": height,
        "center": {"raDeg": round(c_ra, 6), "decDeg": round(c_dec, 6)},
        "fovDeg": {"width": round(fov_w, 4), "height": round(fov_h, 4)},
        "resolutionArcsecPerPx": round(arcsec_per_px, 4),
        "searchRadiusDeg": round(search_radius, 4),
        "queriedCatalogs": queried,
        "unknownCatalogs": unknown,
        "totalFound": total_found,
        "returnedCount": len(objects),
        "countsByCatalog": counts,
        "objects": objects,
        "annotated": annotated,
    }
