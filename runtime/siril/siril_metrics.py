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
except Exception:
    _PILImage = None


def normalize_pixels(arr: np.ndarray, top_down: bool = True) -> np.ndarray:
    """Convert Siril pixel array to float32 (C, H, W) in [0, 1], optionally flipping FITS bottom-up to top-down."""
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
