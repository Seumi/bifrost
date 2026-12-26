#!/usr/bin/env python3
"""Bifrost Siril Bridge — Dual-mode (Live GUI & Headless siril-cli) bifrost/2 IPC runtime.

Runs inside Siril 1.4+'s embedded Python environment via `sirilpy`:
- Live GUI mode: launched from Siril's Scripts menu (`Bifrost_Bridge.py`) or `pyscript`.
  Stays connected to the live Siril GUI without blocking user interaction.
- Headless CLI mode: auto-spawned by `bifrost-siril` MCP server via `siril-cli -s -`.

Speaks the exact `bifrost/2` NDJSON protocol over a local Unix Domain Socket (or Windows
TCP/pipe fallback), sharing 100% of Bifrost Studio's UI, 32-bit scientific metrics,
virtual snapshots/branching, and sequence inspection.
"""

from __future__ import annotations

import atexit
import collections
import dataclasses
import glob
import hashlib
import json
import math
import os
import queue
import re
import shlex
import signal
import socket
import sys
import threading
import time
import traceback
import uuid
from typing import Any, Dict, List, Optional, Tuple

# Ensure sibling siril_metrics.py is importable regardless of Siril's cwd.
_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import numpy as np
import siril_metrics as metrics

try:
    import sirilpy as _sirilpy  # type: ignore
except Exception as _imp_err:  # pragma: no cover
    _sirilpy = None
    _SIRILPY_IMPORT_ERROR = _imp_err
else:
    _SIRILPY_IMPORT_ERROR = None


BIFROST_PROTOCOL = "bifrost/2"
BIFROST_VERSION = "0.2.0.2"
BIFROST_BUILD_ID = "siril-py-0.2.2"

SUPPORTED_OPERATIONS = [
    "image.list",
    "image.describe",
    "image.open",
    "image.save",
    "snapshot.list",
    "snapshot.create",
    "snapshot.restore",
    "snapshot.delete",
    "siril.command",
    "siril.pipeline",
    "siril.python",
    "siril.cd",
    "history.get",
    "history.seek",
    "history.undo",
    "history.redo",
    "history.save_undo",
    "roi.get",
    "roi.set",
    "display.sync_stf",
    "sequence.inspect",
    "sequence.filter",
    "native.image.render",
    "native.image.histogram",
    "native.image.noise",
    "native.image.noise_spectrum",
    "native.image.color_spectrum",
    "native.image.diff_audit",
    "native.image.channel_regression",
    "native.image.artifact_scan",
    "native.image.gradient",
    "native.image.neutrality",
    "native.image.psf",
    "native.image.wcs",
    "native.image.catalog_objects",
    "bridge.shutdown",
]

IMAGE_EXTENSIONS = (".fit", ".fits", ".fts", ".xisf", ".tif", ".tiff", ".png", ".jpg", ".jpeg")


def _hex_fnv1a_64(text: str) -> str:
    h = 14695981039346656037
    prime = 1099511628211
    mask = 0xFFFFFFFFFFFFFFFF
    for byte in text.encode("utf-8"):
        h ^= byte
        h = (h * prime) & mask
    return f"{h:016x}"


def resolve_siril_home() -> str:
    configured = os.environ.get("BIFROST_SIRIL_HOME", "").strip()
    if configured:
        return os.path.abspath(os.path.expanduser(configured))
    base = os.environ.get("BIFROST_HOME", "").strip()
    if base:
        return os.path.join(os.path.abspath(os.path.expanduser(base)), "siril")
    return os.path.join(os.path.expanduser("~"), ".bifrost", "siril")


def instance_endpoint(home_dir: str, instance_id: int) -> str:
    instances_dir = os.path.abspath(os.path.join(home_dir, "instances"))
    if os.name == "nt":
        return f"\\\\.\\pipe\\bifrost-{_hex_fnv1a_64(instances_dir)}-{instance_id}"
    candidate = os.path.abspath(os.path.join(instances_dir, f"{instance_id}.sock"))
    if len(candidate.encode("utf-8")) > 103:
        return f"/tmp/bf-{_hex_fnv1a_64(instances_dir)}-{instance_id}.sock"
    return candidate


def _is_socket_live(sock_path: str) -> bool:
    if os.name == "nt":
        return _win_pipe_exists(sock_path)
    if not os.path.exists(sock_path):
        return False
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.settimeout(0.3)
        s.connect(sock_path)
        return True
    except OSError:
        return False
    finally:
        try:
            s.close()
        except OSError:
            pass


if os.name == "nt":
    import ctypes
    from ctypes import wintypes

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    _INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
    _PIPE_ACCESS_DUPLEX = 0x00000003
    _FILE_FLAG_OVERLAPPED = 0x40000000
    _PIPE_TYPE_BYTE = 0x00000000
    _PIPE_READMODE_BYTE = 0x00000000
    _PIPE_WAIT = 0x00000000
    _PIPE_REJECT_REMOTE_CLIENTS = 0x00000008
    _PIPE_UNLIMITED_INSTANCES = 255
    _ERROR_IO_PENDING = 997
    _ERROR_PIPE_CONNECTED = 535
    _ERROR_BROKEN_PIPE = 109
    _ERROR_PIPE_NOT_CONNECTED = 233
    _ERROR_OPERATION_ABORTED = 995
    _ERROR_MORE_DATA = 234
    _WAIT_OBJECT_0 = 0x00000000
    _WAIT_TIMEOUT = 0x00000102
    _INFINITE = 0xFFFFFFFF

    class _OVERLAPPED(ctypes.Structure):
        _fields_ = [
            ("Internal", ctypes.c_size_t),
            ("InternalHigh", ctypes.c_size_t),
            ("Offset", wintypes.DWORD),
            ("OffsetHigh", wintypes.DWORD),
            ("hEvent", wintypes.HANDLE),
        ]

    _kernel32.CreateNamedPipeW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
        wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
    ]
    _kernel32.CreateNamedPipeW.restype = wintypes.HANDLE
    _kernel32.ConnectNamedPipe.argtypes = [wintypes.HANDLE, ctypes.POINTER(_OVERLAPPED)]
    _kernel32.ConnectNamedPipe.restype = wintypes.BOOL
    _kernel32.DisconnectNamedPipe.argtypes = [wintypes.HANDLE]
    _kernel32.DisconnectNamedPipe.restype = wintypes.BOOL
    _kernel32.ReadFile.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(_OVERLAPPED),
    ]
    _kernel32.ReadFile.restype = wintypes.BOOL
    _kernel32.WriteFile.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(_OVERLAPPED),
    ]
    _kernel32.WriteFile.restype = wintypes.BOOL
    _kernel32.FlushFileBuffers.argtypes = [wintypes.HANDLE]
    _kernel32.FlushFileBuffers.restype = wintypes.BOOL
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _kernel32.CloseHandle.restype = wintypes.BOOL
    _kernel32.CreateEventW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR]
    _kernel32.CreateEventW.restype = wintypes.HANDLE
    _kernel32.ResetEvent.argtypes = [wintypes.HANDLE]
    _kernel32.ResetEvent.restype = wintypes.BOOL
    _kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    _kernel32.WaitForSingleObject.restype = wintypes.DWORD
    _kernel32.GetOverlappedResult.argtypes = [
        wintypes.HANDLE, ctypes.POINTER(_OVERLAPPED),
        ctypes.POINTER(wintypes.DWORD), wintypes.BOOL,
    ]
    _kernel32.GetOverlappedResult.restype = wintypes.BOOL
    _kernel32.CancelIoEx.argtypes = [wintypes.HANDLE, ctypes.POINTER(_OVERLAPPED)]
    _kernel32.CancelIoEx.restype = wintypes.BOOL
    _kernel32.WaitNamedPipeW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD]
    _kernel32.WaitNamedPipeW.restype = wintypes.BOOL

    def _win_pipe_exists(pipe_name: str) -> bool:
        try:
            if _kernel32.WaitNamedPipeW(pipe_name, 50):
                return True
            err = ctypes.get_last_error()
            # ERROR_SEM_TIMEOUT (121) means the pipe exists but all instances are busy.
            return err == 121
        except Exception:
            return False

    def _win_create_pipe_instance(pipe_name: str) -> int:
        handle = _kernel32.CreateNamedPipeW(
            pipe_name,
            _PIPE_ACCESS_DUPLEX | _FILE_FLAG_OVERLAPPED,
            _PIPE_TYPE_BYTE | _PIPE_READMODE_BYTE | _PIPE_WAIT | _PIPE_REJECT_REMOTE_CLIENTS,
            _PIPE_UNLIMITED_INSTANCES,
            65536,
            65536,
            0,
            None,
        )
        if handle in (None, 0, _INVALID_HANDLE_VALUE, -1):
            err = ctypes.get_last_error()
            raise OSError(err, f"CreateNamedPipeW failed for {pipe_name} (winerr={err})")
        return handle

    class _WinNamedPipeConn:
        """Socket-compatible overlapped Windows Named Pipe connection."""

        def __init__(self, handle: int) -> None:
            self._handle: Optional[int] = handle
            self._timeout: Optional[float] = None
            self._read_event = _kernel32.CreateEventW(None, True, False, None)
            self._write_event = _kernel32.CreateEventW(None, True, False, None)
            self._close_lock = threading.Lock()

        def settimeout(self, timeout: Optional[float]) -> None:
            self._timeout = timeout

        def recv(self, bufsize: int) -> bytes:
            h = self._handle
            if h is None:
                return b""
            buf = ctypes.create_string_buffer(bufsize)
            nread = wintypes.DWORD(0)
            _kernel32.ResetEvent(self._read_event)
            ov = _OVERLAPPED()
            ov.hEvent = self._read_event
            ok = _kernel32.ReadFile(h, buf, bufsize, ctypes.byref(nread), ctypes.byref(ov))
            if ok:
                return buf.raw[: nread.value]
            err = ctypes.get_last_error()
            if err in (_ERROR_BROKEN_PIPE, _ERROR_PIPE_NOT_CONNECTED):
                return b""
            if err == _ERROR_MORE_DATA:
                return buf.raw[: nread.value]
            if err != _ERROR_IO_PENDING:
                raise OSError(err, f"ReadFile failed (winerr={err})")

            wait_ms = _INFINITE if self._timeout is None else max(1, int(self._timeout * 1000))
            wait_res = _kernel32.WaitForSingleObject(self._read_event, wait_ms)
            if wait_res == _WAIT_TIMEOUT:
                _kernel32.CancelIoEx(h, ctypes.byref(ov))
                # Wait briefly so the kernel releases the OVERLAPPED structure before stack unwind.
                _kernel32.GetOverlappedResult(h, ctypes.byref(ov), ctypes.byref(nread), True)
                if nread.value > 0:
                    return buf.raw[: nread.value]
                raise socket.timeout("timed out")
            if wait_res != _WAIT_OBJECT_0:
                raise OSError(f"WaitForSingleObject failed: {wait_res}")
            if not _kernel32.GetOverlappedResult(h, ctypes.byref(ov), ctypes.byref(nread), False):
                err2 = ctypes.get_last_error()
                if err2 in (_ERROR_BROKEN_PIPE, _ERROR_PIPE_NOT_CONNECTED, _ERROR_OPERATION_ABORTED):
                    return b""
                if err2 != _ERROR_MORE_DATA:
                    raise OSError(err2, f"GetOverlappedResult(read) failed (winerr={err2})")
            return buf.raw[: nread.value]

        def sendall(self, data: bytes) -> None:
            h = self._handle
            if h is None:
                raise OSError("Pipe closed")
            view = memoryview(data)
            offset = 0
            total = len(data)
            while offset < total:
                chunk = bytes(view[offset : offset + 65536])
                nwritten = wintypes.DWORD(0)
                _kernel32.ResetEvent(self._write_event)
                ov = _OVERLAPPED()
                ov.hEvent = self._write_event
                ok = _kernel32.WriteFile(h, chunk, len(chunk), ctypes.byref(nwritten), ctypes.byref(ov))
                if not ok:
                    err = ctypes.get_last_error()
                    if err != _ERROR_IO_PENDING:
                        raise OSError(err, f"WriteFile failed (winerr={err})")
                    wait_res = _kernel32.WaitForSingleObject(self._write_event, 30_000)
                    if wait_res != _WAIT_OBJECT_0:
                        _kernel32.CancelIoEx(h, ctypes.byref(ov))
                        _kernel32.GetOverlappedResult(h, ctypes.byref(ov), ctypes.byref(nwritten), True)
                        raise OSError(f"Pipe write timed out (wait={wait_res})")
                    if not _kernel32.GetOverlappedResult(h, ctypes.byref(ov), ctypes.byref(nwritten), False):
                        err2 = ctypes.get_last_error()
                        raise OSError(err2, f"GetOverlappedResult(write) failed (winerr={err2})")
                if nwritten.value == 0:
                    raise OSError("Pipe write transferred 0 bytes")
                offset += nwritten.value

        def close(self) -> None:
            with self._close_lock:
                h = self._handle
                self._handle = None
                if h is not None:
                    try:
                        _kernel32.CancelIoEx(h, None)
                    except Exception:
                        pass
                    try:
                        _kernel32.DisconnectNamedPipe(h)
                    except Exception:
                        pass
                    try:
                        _kernel32.CloseHandle(h)
                    except Exception:
                        pass
                for ev_attr in ("_read_event", "_write_event"):
                    ev = getattr(self, ev_attr, None)
                    setattr(self, ev_attr, None)
                    if ev:
                        try:
                            _kernel32.CloseHandle(ev)
                        except Exception:
                            pass
else:
    def _win_pipe_exists(_pipe_name: str) -> bool:
        return False


def choose_slot(home_dir: str, preferred_slot: Optional[int], is_cli: bool) -> int:
    instances_dir = os.path.join(home_dir, "instances")
    os.makedirs(instances_dir, exist_ok=True)
    if preferred_slot is not None and preferred_slot > 0:
        return preferred_slot
    start = 101 if is_cli else 1
    for slot in range(start, start + 50):
        ep = instance_endpoint(home_dir, slot)
        if not _is_socket_live(ep):
            return slot
    return start


def _quote_siril_arg(arg: str) -> str:
    if not arg:
        return "''"
    if any(ch in arg for ch in (" ", "\t", '"', "'")):
        escaped = arg.replace("'", "\\'")
        return f"'{escaped}'"
    return arg


def _safe_id(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", name.strip())
    return cleaned.strip("._-") or "snapshot"


def _header_to_dict(header: Any) -> Dict[str, Any]:
    if isinstance(header, dict):
        return {str(k).upper(): v for k, v in header.items()}
    if not isinstance(header, str):
        return {}
    out: Dict[str, Any] = {}
    for line in header.splitlines():
        if "=" not in line:
            continue
        key, rest = line.split("=", 1)
        k = key.strip().upper()
        if not k or k in ("COMMENT", "HISTORY"):
            continue
        val_part = rest.split("/", 1)[0].strip()
        if len(val_part) >= 2 and val_part[0] == "'" and val_part[-1] == "'":
            out[k] = val_part[1:-1].strip()
        elif val_part in ("T", "F"):
            out[k] = val_part == "T"
        else:
            try:
                out[k] = int(val_part) if "." not in val_part and "E" not in val_part.upper() else float(val_part)
            except Exception:
                out[k] = val_part
    return out


def _is_top_down_header(header_dict: Dict[str, Any]) -> bool:
    roworder = str(header_dict.get("ROWORDER", "")).strip().upper()
    return roworder == "TOP-DOWN"


def _minimal_fits_header(raw: np.ndarray) -> str:
    """Build a valid 80-char-padded FITS header for siril.save_image_file when none exists."""
    bitpix = -32 if raw.dtype == np.float32 else 16
    if raw.ndim == 2:
        h, w = raw.shape
        cards = [
            f"{'SIMPLE':<8}= {'T':>20}",
            f"{'BITPIX':<8}= {bitpix:>20}",
            f"{'NAXIS':<8}= {2:>20}",
            f"{'NAXIS1':<8}= {w:>20}",
            f"{'NAXIS2':<8}= {h:>20}",
            "END",
        ]
    else:
        c, h, w = raw.shape
        cards = [
            f"{'SIMPLE':<8}= {'T':>20}",
            f"{'BITPIX':<8}= {bitpix:>20}",
            f"{'NAXIS':<8}= {3:>20}",
            f"{'NAXIS1':<8}= {w:>20}",
            f"{'NAXIS2':<8}= {h:>20}",
            f"{'NAXIS3':<8}= {c:>20}",
            "END",
        ]
    return "\n".join(cards) + "\n"


@dataclasses.dataclass
class SnapshotEntry:
    id: str
    label: str
    file_path: str
    width: int
    height: int
    channels: int
    bits: int
    floating_point: bool
    has_wcs: bool
    created_at: float
    header_str: str
    header_dict: Dict[str, Any]
    note: Optional[str] = None


class SirilBridgeCore:
    """Thread-safe dispatcher owning the SirilInterface connection, snapshots, and scientific operations."""

    def __init__(self, siril: Any, home_dir: str, instance_id: int, is_cli: bool) -> None:
        self.siril = siril
        self.home_dir = home_dir
        self.instance_id = instance_id
        self.is_cli = is_cli
        self.mode = "cli" if is_cli else "gui"
        self.session_id = uuid.uuid4().hex
        self.pid = os.getpid()
        self.endpoint = instance_endpoint(home_dir, instance_id)
        self.descriptor_path = os.path.join(home_dir, "instances", f"{instance_id}.json")
        self.snapshot_dir = os.path.join(home_dir, "snapshots", self.session_id[:12])
        os.makedirs(self.snapshot_dir, exist_ok=True)

        self.state = "idle"
        self.active_id = ""
        self.stopping = False
        self.shutdown_event = threading.Event()

        # Snapshot registry + small RAM cache (max 10 frames) for instant A/B & 3x3 switching
        self.snapshots: "collections.OrderedDict[str, SnapshotEntry]" = collections.OrderedDict()
        self._pixel_cache: "collections.OrderedDict[str, np.ndarray]" = collections.OrderedDict()
        self._max_pixel_cache = 10
        self._undo_depth = 0
        self._redo_depth = 0
        self._undo_log: List[str] = []

        # Single serialized worker queue so all SirilInterface IPC calls execute strictly in order.
        self._op_lock = threading.Lock()
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._jobs_lock = threading.Lock()

    def runtime_info(self) -> Dict[str, Any]:
        return {
            "protocol": BIFROST_PROTOCOL,
            "runtime": "Bifrost",
            "engine": "siril",
            "mode": self.mode,
            "version": BIFROST_VERSION,
            "buildId": BIFROST_BUILD_ID,
            "instanceId": self.instance_id,
            "pid": self.pid,
            "sessionId": self.session_id,
            "state": "stopping" if self.stopping else self.state,
            "activeId": self.active_id,
            "endpoint": self.endpoint,
            "operations": list(SUPPORTED_OPERATIONS),
        }

    def _log(self, msg: str, ok: bool = True) -> None:
        try:
            if _sirilpy is not None:
                color = _sirilpy.LogColor.GREEN if ok else _sirilpy.LogColor.SALMON
                self.siril.log(f"[Bifrost] {msg}", color)
        except Exception:
            pass

    def _cache_put(self, key: str, chw: np.ndarray) -> None:
        self._pixel_cache.pop(key, None)
        self._pixel_cache[key] = chw
        while len(self._pixel_cache) > self._max_pixel_cache:
            self._pixel_cache.popitem(last=False)

    def _current_label(self) -> str:
        try:
            fn = self.siril.get_image_filename()
            if fn:
                stem = os.path.splitext(os.path.basename(fn))[0]
                if stem and stem not in self.snapshots:
                    return stem
        except Exception:
            pass
        return "current"

    def _is_current_alias(self, view_id: Optional[str]) -> bool:
        if not view_id or view_id == "current":
            return True
        if view_id in self.snapshots:
            return False
        return view_id == self._current_label()

    def _get_current_header(self) -> Tuple[str, Dict[str, Any]]:
        try:
            raw = self.siril.get_image_fits_header(return_as="str")
            hstr = raw if isinstance(raw, str) else ""
            return hstr, _header_to_dict(hstr)
        except Exception:
            return "", {}

    def _get_current_pixels_and_meta(self) -> Tuple[np.ndarray, Dict[str, Any], str]:
        if not self.siril.is_image_loaded():
            raise RuntimeError("No image is currently loaded in Siril. Open an image first with open_image.")
        raw = self.siril.get_image_pixeldata(preview=False)
        if raw is None:
            raise RuntimeError("Siril returned empty pixel data for the active image.")
        hstr, hdict = self._get_current_header()
        # Siril stores FITS bottom-up unless ROWORDER == 'TOP-DOWN'
        chw = metrics.normalize_pixels(raw, top_down=not _is_top_down_header(hdict))
        return chw, hdict, hstr

    def _resolve_view_pixels(self, view_id: Optional[str]) -> Tuple[np.ndarray, Dict[str, Any], str, bool]:
        """Resolve 'current', a snapshot ID, or an image file path to (float32 CHW top-down, header_dict, resolved_id, is_current)."""
        if self._is_current_alias(view_id):
            chw, hdict, _ = self._get_current_pixels_and_meta()
            return chw, hdict, self._current_label(), True

        assert view_id is not None
        if view_id in self.snapshots:
            snap = self.snapshots[view_id]
            cached = self._pixel_cache.get(view_id)
            if cached is not None:
                return cached, snap.header_dict, view_id, False
            ffit = self.siril.load_image_from_file(snap.file_path, with_pixels=True, preview=False)
            if ffit is None or ffit.data is None:
                raise RuntimeError(f"Unable to read snapshot '{view_id}' from {snap.file_path}")
            chw = metrics.normalize_pixels(ffit.data, top_down=not _is_top_down_header(snap.header_dict))
            self._cache_put(view_id, chw)
            return chw, snap.header_dict, view_id, False

        # Fallback: file in Siril working directory or absolute path
        candidate_path = view_id if os.path.isabs(view_id) else os.path.join(self.siril.get_siril_wd(), view_id)
        if os.path.isfile(candidate_path):
            ffit = self.siril.load_image_from_file(candidate_path, with_pixels=True, preview=False)
            if ffit is None or ffit.data is None:
                raise RuntimeError(f"Siril could not load image file: {candidate_path}")
            hdict = _header_to_dict(getattr(ffit, "header", ""))
            chw = metrics.normalize_pixels(ffit.data, top_down=not _is_top_down_header(hdict))
            return chw, hdict, view_id, False

        raise RuntimeError(f"Unknown Siril view or snapshot '{view_id}'. Use list_open_images to inspect available views.")

    def _current_image_item(self) -> Optional[Dict[str, Any]]:
        if not self.siril.is_image_loaded():
            return None
        shape = self.siril.get_image_shape()
        if not shape:
            return None
        c, h, w = int(shape[0]), int(shape[1]), int(shape[2])
        fn = None
        try:
            fn = self.siril.get_image_filename()
        except Exception:
            pass
        _, hdict = self._get_current_header()
        bitpix = int(hdict.get("BITPIX", -32)) if str(hdict.get("BITPIX", "")).lstrip("-").isdigit() else -32
        floating = bitpix < 0
        bits = abs(bitpix) if bitpix != 0 else 32
        has_wcs = bool(hdict.get("CRVAL1") is not None and (hdict.get("CD1_1") is not None or hdict.get("CDELT1") is not None))
        label = self._current_label()
        return {
            "id": label,
            "isCurrent": True,
            "visible": True,
            "filePath": fn,
            "geometry": {"width": w, "height": h, "channels": c},
            "sample": {"bits": bits, "floatingPoint": floating, "color": c >= 3},
            "astrometry": {"hasSolution": has_wcs},
            "views": [{"id": label, "kind": "main"}],
        }

    # --- Operations ---

    def op_image_list(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        images: List[Dict[str, Any]] = []
        cur = self._current_image_item()
        if cur is not None:
            images.append(cur)
        for snap in self.snapshots.values():
            images.append({
                "id": snap.id,
                "isSnapshot": True,
                "visible": True,
                "filePath": snap.file_path,
                "geometry": {"width": snap.width, "height": snap.height, "channels": snap.channels},
                "sample": {"bits": snap.bits, "floatingPoint": snap.floating_point, "color": snap.channels >= 3},
                "astrometry": {"hasSolution": snap.has_wcs},
                "views": [{"id": snap.id, "kind": "main"}],
            })

        wd = ""
        try:
            wd = self.siril.get_siril_wd() or ""
        except Exception:
            pass

        seq_loaded = False
        seq_info = None
        try:
            seq_loaded = bool(self.siril.is_sequence_loaded())
            if seq_loaded:
                sq = self.siril.get_seq()
                if sq is not None:
                    seq_info = {
                        "seqname": sq.seqname,
                        "number": int(sq.number),
                        "selected": int(sq.selnum),
                        "width": int(sq.rx),
                        "height": int(sq.ry),
                        "channels": int(sq.nb_layers),
                    }
        except Exception:
            pass

        return {
            "images": images,
            "workingDirectory": wd,
            "sequenceLoaded": seq_loaded,
            "sequence": seq_info,
            "mode": self.mode,
        }

    def op_image_describe(self, args: Dict[str, Any]) -> Dict[str, Any]:
        view_id = args.get("viewId")
        include_keywords = bool(args.get("includeKeywords", True))
        chw, hdict, resolved_id, is_cur = self._resolve_view_pixels(view_id)
        c, h, w = chw.shape
        wcs = metrics.parse_wcs_from_header(
            hdict, w, h, resolved_id,
            pix2radec_fn=self._make_pix2radec(h, hdict) if is_cur else None,
        )
        stats: List[Dict[str, Any]] = []
        if is_cur:
            for ch in range(c):
                try:
                    st = self.siril.get_image_stats(ch)
                    if st is not None:
                        stats.append({
                            "channel": ch,
                            "mean": float(st.mean),
                            "median": float(st.median),
                            "sigma": float(st.sigma),
                            "mad": float(st.mad),
                            "min": float(st.min),
                            "max": float(st.max),
                            "bgnoise": float(st.bgnoise),
                        })
                except Exception:
                    pass
        if not stats:
            for ch in range(c):
                plane = chw[ch]
                med = float(np.median(plane))
                stats.append({
                    "channel": ch,
                    "mean": float(np.mean(plane)),
                    "median": med,
                    "sigma": float(np.std(plane)),
                    "mad": float(np.median(np.abs(plane - med))) * 1.4826,
                    "min": float(np.min(plane)),
                    "max": float(np.max(plane)),
                })

        history: List[str] = []
        if is_cur:
            try:
                history = list(self.siril.get_image_history() or [])
            except Exception:
                pass

        return {
            "id": resolved_id,
            "isCurrent": is_cur,
            "isSnapshot": resolved_id in self.snapshots,
            "filePath": self.siril.get_image_filename() if is_cur else (
                self.snapshots[resolved_id].file_path if resolved_id in self.snapshots else None
            ),
            "workingDirectory": self.siril.get_siril_wd(),
            "geometry": {"width": w, "height": h, "channels": c},
            "astrometry": wcs,
            "stats": stats,
            "historyCount": len(history),
            "history": history[-30:],
            **({"keywords": hdict} if include_keywords else {}),
        }

    def op_image_open(self, args: Dict[str, Any]) -> Dict[str, Any]:
        file_path = str(args.get("filePath") or args.get("path") or "").strip()
        if not file_path:
            raise ValueError("filePath is required")
        abs_path = os.path.abspath(os.path.expanduser(file_path))
        if not os.path.isfile(abs_path):
            raise FileNotFoundError(f"Image file not found: {abs_path}")
        if args.get("setWorkingDir", False):
            self.siril.cmd("cd", _quote_siril_arg(os.path.dirname(abs_path)))
        self.siril.cmd("load", _quote_siril_arg(abs_path))
        self._undo_depth = 0
        self._redo_depth = 0
        self._undo_log = [f"load {os.path.basename(abs_path)}"]
        item = self._current_image_item()
        return {"opened": True, "filePath": abs_path, "image": item}

    def op_image_save(self, args: Dict[str, Any]) -> Dict[str, Any]:
        if not self.siril.is_image_loaded():
            raise RuntimeError("No image is currently loaded in Siril.")
        output_path = str(args.get("filePath") or args.get("path") or "").strip()
        if not output_path:
            raise ValueError("filePath is required")
        abs_path = os.path.abspath(os.path.expanduser(output_path))
        os.makedirs(os.path.dirname(abs_path) or ".", exist_ok=True)
        ext = os.path.splitext(abs_path)[1].lower()
        base_no_ext = os.path.splitext(abs_path)[0]
        if ext in (".tif", ".tiff"):
            bits = int(args.get("bits", 16))
            cmd_name = "savetif32" if bits >= 32 else ("savetif8" if bits <= 8 else "savetif")
            self.siril.cmd(cmd_name, _quote_siril_arg(base_no_ext))
            saved_path = base_no_ext + ".tif"
        elif ext in (".jpg", ".jpeg"):
            quality = max(1, min(100, int(args.get("quality", 95))))
            self.siril.cmd("savejpg", _quote_siril_arg(base_no_ext), str(quality))
            saved_path = base_no_ext + ".jpg"
        elif ext == ".png":
            self.siril.cmd("savepng", _quote_siril_arg(base_no_ext))
            saved_path = base_no_ext + ".png"
        else:
            self.siril.cmd("save", _quote_siril_arg(abs_path))
            saved_path = abs_path if os.path.isfile(abs_path) else (base_no_ext + ".fit")
        return {
            "saved": True,
            "requestedPath": abs_path,
            "savedPath": saved_path if os.path.isfile(saved_path) else abs_path,
            "bytes": os.path.getsize(saved_path) if os.path.isfile(saved_path) else None,
        }

    def op_snapshot_list(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "snapshots": [
                {
                    "id": s.id,
                    "label": s.label,
                    "filePath": s.file_path,
                    "width": s.width,
                    "height": s.height,
                    "channels": s.channels,
                    "createdAt": s.created_at,
                    "note": s.note,
                }
                for s in self.snapshots.values()
            ]
        }

    def op_snapshot_create(self, args: Dict[str, Any]) -> Dict[str, Any]:
        if not self.siril.is_image_loaded():
            raise RuntimeError("No image is loaded in Siril to snapshot.")
        raw_name = str(args.get("name") or f"snap_{len(self.snapshots) + 1:02d}").strip()
        snap_id = _safe_id(raw_name)
        if snap_id == self._current_label() or snap_id == "current":
            snap_id = f"{snap_id}_snap"
        raw = self.siril.get_image_pixeldata(preview=False)
        if raw is None:
            raise RuntimeError("Failed to read pixel data for snapshot.")
        hstr, hdict = self._get_current_header()
        chw = metrics.normalize_pixels(raw, top_down=not _is_top_down_header(hdict))
        c, h, w = chw.shape
        snap_path = os.path.join(self.snapshot_dir, f"{snap_id}.fit")
        # Persist lossless 32-bit FITS without changing Siril's active canvas filename
        self.siril.save_image_file(raw, header=hstr if hstr.strip() else _minimal_fits_header(raw), filename=snap_path)
        has_wcs = bool(hdict.get("CRVAL1") is not None and (hdict.get("CD1_1") is not None or hdict.get("CDELT1") is not None))
        entry = SnapshotEntry(
            id=snap_id,
            label=raw_name,
            file_path=snap_path,
            width=w,
            height=h,
            channels=c,
            bits=32 if raw.dtype == np.float32 else 16,
            floating_point=raw.dtype == np.float32,
            has_wcs=has_wcs,
            created_at=time.time(),
            header_str=hstr,
            header_dict=hdict,
            note=args.get("note"),
        )
        self.snapshots[snap_id] = entry
        self._cache_put(snap_id, chw)
        return {
            "created": True,
            "snapshot": {
                "id": entry.id,
                "label": entry.label,
                "filePath": entry.file_path,
                "width": entry.width,
                "height": entry.height,
                "channels": entry.channels,
                "note": entry.note,
            },
        }

    def op_snapshot_restore(self, args: Dict[str, Any]) -> Dict[str, Any]:
        snap_id = str(args.get("name") or args.get("snapshotId") or "").strip()
        if snap_id not in self.snapshots:
            raise KeyError(f"Snapshot '{snap_id}' not found.")
        snap = self.snapshots[snap_id]
        if self.siril.is_image_loaded():
            try:
                self.siril.undo_save_state(f"Before restore {snap_id}"[:68])
                self._undo_depth += 1
                self._redo_depth = 0
                self._undo_log.append(f"restore {snap_id}")
            except Exception:
                pass
        # Prefer in-place pixel restore via image_lock so Siril's active canvas filename stays unchanged
        restored_in_place = False
        try:
            if self.siril.is_image_loaded():
                ffit = self.siril.load_image_from_file(snap.file_path, with_pixels=True, preview=False)
                if ffit is not None and ffit.data is not None:
                    with self.siril.image_lock():
                        self.siril.set_image_pixeldata(ffit.data)
                    restored_in_place = True
        except Exception:
            restored_in_place = False
        if not restored_in_place:
            self.siril.cmd("load", _quote_siril_arg(snap.file_path))
        return {"restored": True, "snapshotId": snap_id, "image": self._current_image_item()}

    def op_snapshot_delete(self, args: Dict[str, Any]) -> Dict[str, Any]:
        snap_id = str(args.get("name") or args.get("snapshotId") or "").strip()
        entry = self.snapshots.pop(snap_id, None)
        self._pixel_cache.pop(snap_id, None)
        if entry is None:
            return {"deleted": False, "snapshotId": snap_id}
        try:
            if os.path.isfile(entry.file_path):
                os.unlink(entry.file_path)
        except OSError:
            pass
        return {"deleted": True, "snapshotId": snap_id}

    def _capture_log_len(self) -> int:
        try:
            log = self.siril.get_siril_log()
            return len(log) if isinstance(log, str) else 0
        except Exception:
            return 0

    def _read_log_tail(self, prev_len: int) -> str:
        try:
            log = self.siril.get_siril_log()
            if isinstance(log, str) and len(log) > prev_len:
                return log[prev_len:].strip()[-4000:]
        except Exception:
            pass
        return ""

    def op_siril_command(self, args: Dict[str, Any]) -> Dict[str, Any]:
        command = str(args.get("command") or "").strip()
        if not command:
            raise ValueError("command is required")
        cmd_args = args.get("args")
        save_undo = bool(args.get("saveUndo", True))
        undo_label = str(args.get("undoLabel") or command)[:68]

        if save_undo and self.siril.is_image_loaded():
            first_tok = command.split()[0].lower()
            if first_tok not in ("load", "cd", "save", "savetif", "savetif32", "savejpg", "savepng", "stat", "bg", "findstar", "psf"):
                try:
                    self.siril.undo_save_state(undo_label)
                    self._undo_depth += 1
                    self._redo_depth = 0
                    self._undo_log.append(undo_label)
                except Exception:
                    pass

        before_len = self._capture_log_len()
        t0 = time.monotonic()
        if isinstance(cmd_args, list) and len(cmd_args) > 0:
            tokens = [command] + [str(a) for a in cmd_args]
            self.siril.cmd(*tokens)
            executed = " ".join(tokens)
        else:
            self.siril.cmd(command)
            executed = command
        elapsed_ms = int(round((time.monotonic() - t0) * 1000))
        log_tail = self._read_log_tail(before_len)
        return {
            "executed": executed,
            "elapsedMs": elapsed_ms,
            "log": log_tail,
            "image": self._current_image_item(),
        }

    def op_siril_pipeline(self, args: Dict[str, Any]) -> Dict[str, Any]:
        steps = args.get("steps")
        if not isinstance(steps, list) or len(steps) == 0:
            raise ValueError("steps must be a non-empty list")
        snap_before = args.get("snapshotBefore")
        snap_after = args.get("snapshotAfter")
        results: List[Dict[str, Any]] = []

        if snap_before and self.siril.is_image_loaded():
            self.op_snapshot_create({"name": str(snap_before)})

        for idx, step in enumerate(steps):
            if isinstance(step, str):
                step_args: Dict[str, Any] = {"command": step}
            elif isinstance(step, dict):
                step_args = step
            else:
                raise ValueError(f"Step {idx} must be a command string or object")
            res = self.op_siril_command(step_args)
            results.append({"stepIndex": idx, **res})

        if snap_after and self.siril.is_image_loaded():
            self.op_snapshot_create({"name": str(snap_after)})

        return {
            "completedSteps": len(results),
            "results": results,
            "image": self._current_image_item(),
        }

    def op_siril_python(self, args: Dict[str, Any]) -> Dict[str, Any]:
        code = str(args.get("code") or "")
        if not code.strip():
            raise ValueError("code is required")
        save_undo = bool(args.get("saveUndo", True))
        if save_undo and self.siril.is_image_loaded():
            try:
                self.siril.undo_save_state("Bifrost Python script")
                self._undo_depth += 1
                self._redo_depth = 0
                self._undo_log.append("python")
            except Exception:
                pass
        ns: Dict[str, Any] = {"siril": self.siril, "np": np, "result": None}
        before_len = self._capture_log_len()
        t0 = time.monotonic()
        exec(compile(code, "<bifrost-siril-python>", "exec"), ns, ns)
        elapsed_ms = int(round((time.monotonic() - t0) * 1000))
        res_val = ns.get("result")
        try:
            json.dumps(res_val)
        except TypeError:
            res_val = repr(res_val)
        return {
            "result": res_val,
            "elapsedMs": elapsed_ms,
            "log": self._read_log_tail(before_len),
            "image": self._current_image_item(),
        }

    def op_siril_cd(self, args: Dict[str, Any]) -> Dict[str, Any]:
        directory = args.get("directory")
        if directory:
            abs_dir = os.path.abspath(os.path.expanduser(str(directory)))
            if not os.path.isdir(abs_dir):
                raise FileNotFoundError(f"Directory not found: {abs_dir}")
            self.siril.cmd("cd", _quote_siril_arg(abs_dir))
        wd = self.siril.get_siril_wd()
        files: List[str] = []
        if wd and os.path.isdir(wd):
            for name in sorted(os.listdir(wd)):
                if name.lower().endswith(IMAGE_EXTENSIONS) or name.lower().endswith(".seq"):
                    files.append(name)
        return {"workingDirectory": wd, "files": files[:100]}

    def op_history_get(self, args: Dict[str, Any]) -> Dict[str, Any]:
        view_id = args.get("viewId") or self._current_label()
        entries: List[Dict[str, Any]] = []
        if self.siril.is_image_loaded():
            try:
                raw_hist = list(self.siril.get_image_history() or [])
                for i, line in enumerate(raw_hist):
                    entries.append({"containerIndex": i, "processId": str(line)})
            except Exception:
                pass
        pos = max(len(entries), self._undo_depth)
        total = pos + self._redo_depth
        return {
            "viewId": view_id,
            "viewUniqueId": f"siril:{self.session_id[:8]}:{view_id}",
            "position": pos,
            "canUndo": self._undo_depth > 0 or len(entries) > 0,
            "canRedo": self._redo_depth > 0,
            "totalEntries": total,
            "entries": entries,
            "undoDepth": self._undo_depth,
            "redoDepth": self._redo_depth,
        }

    def op_history_undo(self, args: Dict[str, Any]) -> Dict[str, Any]:
        steps = max(1, int(args.get("steps", 1)))
        for _ in range(steps):
            self.siril.undo()
            self._undo_depth = max(0, self._undo_depth - 1)
            self._redo_depth += 1
        return {"action": "undo", "steps": steps, "history": self.op_history_get({})}

    def op_history_redo(self, args: Dict[str, Any]) -> Dict[str, Any]:
        steps = max(1, int(args.get("steps", 1)))
        for _ in range(steps):
            self.siril.redo()
            self._redo_depth = max(0, self._redo_depth - 1)
            self._undo_depth += 1
        return {"action": "redo", "steps": steps, "history": self.op_history_get({})}

    def op_history_seek(self, args: Dict[str, Any]) -> Dict[str, Any]:
        delta = args.get("delta")
        if delta is not None:
            d = int(delta)
            if d < 0:
                return self.op_history_undo({"steps": abs(d)})
            if d > 0:
                return self.op_history_redo({"steps": d})
            return {"action": "noop", "history": self.op_history_get({})}
        target_pos = args.get("position")
        if target_pos is not None:
            cur = self.op_history_get({})
            diff = int(target_pos) - int(cur["position"])
            if diff < 0:
                return self.op_history_undo({"steps": abs(diff)})
            if diff > 0:
                return self.op_history_redo({"steps": diff})
        return {"action": "noop", "history": self.op_history_get({})}

    def op_history_save_undo(self, args: Dict[str, Any]) -> Dict[str, Any]:
        label = str(args.get("label") or "Bifrost checkpoint")[:68]
        self.siril.undo_save_state(label)
        self._undo_depth += 1
        self._redo_depth = 0
        self._undo_log.append(label)
        return {"saved": True, "label": label, "history": self.op_history_get({})}

    def op_roi_get(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        sel = self.siril.get_siril_selection()
        if not sel:
            return {"hasSelection": False, "rect": None}
        x, y, w, h = [int(v) for v in sel]
        return {"hasSelection": True, "selection": {"x": x, "y": y, "width": w, "height": h}, "rect": [x, y, x + w, y + h]}

    def op_roi_set(self, args: Dict[str, Any]) -> Dict[str, Any]:
        rect = args.get("rect")
        if rect is None:
            self.siril.set_siril_selection(0, 0, 0, 0)
            return {"cleared": True, "rect": None}
        x0, y0, x1, y1 = [int(round(v)) for v in rect]
        w = max(1, x1 - x0)
        h = max(1, y1 - y0)
        self.siril.set_siril_selection(x0, y0, w, h)
        return {"set": True, "rect": [x0, y0, x0 + w, y0 + h]}

    def op_display_sync_stf(self, args: Dict[str, Any]) -> Dict[str, Any]:
        mode = str(args.get("stfMode") or args.get("stf") or "auto")
        if self.is_cli or _sirilpy is None:
            return {"synced": False, "reason": "Display STF sync only applies in Siril GUI mode", "mode": mode}
        stf_enum = _sirilpy.STFType
        if mode == "asis":
            self.siril.set_siril_stf(stf_enum.LINEAR_DISPLAY)
        elif mode == "auto_unlinked":
            self.siril.set_siril_stf(stf_enum.AUTOSTRETCH_DISPLAY)
            self.siril.set_siril_stf_linked(False)
        else:
            self.siril.set_siril_stf(stf_enum.AUTOSTRETCH_DISPLAY)
            self.siril.set_siril_stf_linked(True)
        return {"synced": True, "stfMode": mode}

    def op_sequence_inspect(self, args: Dict[str, Any]) -> Dict[str, Any]:
        seq_name = args.get("seqName")
        if seq_name:
            self.siril.cmd("load_seq", _quote_siril_arg(str(seq_name)))
        if not self.siril.is_sequence_loaded():
            return {"loaded": False, "message": "No sequence is currently loaded in Siril."}
        sq = self.siril.get_seq()
        if sq is None:
            return {"loaded": False, "message": "Failed to read sequence metadata."}
        layer = int(args.get("channel", 1 if sq.nb_layers >= 3 else 0))
        layer = max(0, min(max(0, sq.nb_layers - 1), layer))
        max_frames = max(1, min(500, int(args.get("maxFrames", 200))))

        frames: List[Dict[str, Any]] = []
        fwhms: List[float] = []
        roundnesses: List[float] = []
        bgs: List[float] = []
        for idx in range(min(int(sq.number), max_frames)):
            img_p = sq.imgparam[idx] if sq.imgparam and idx < len(sq.imgparam) else None
            reg_p = (
                sq.regparam[layer][idx]
                if sq.regparam and layer < len(sq.regparam) and sq.regparam[layer] and idx < len(sq.regparam[layer])
                else None
            )
            st_p = (
                sq.stats[layer][idx]
                if sq.stats and layer < len(sq.stats) and sq.stats[layer] and idx < len(sq.stats[layer])
                else None
            )
            included = bool(img_p.incl) if img_p is not None else True
            fwhm = float(reg_p.fwhm) if reg_p is not None and getattr(reg_p, "fwhm", -1) > 0 else None
            wfwhm = float(reg_p.weighted_fwhm) if reg_p is not None and getattr(reg_p, "weighted_fwhm", -1) > 0 else None
            rnd = float(reg_p.roundness) if reg_p is not None and getattr(reg_p, "roundness", -1) > 0 else None
            bg = float(reg_p.background_lvl) if reg_p is not None and getattr(reg_p, "background_lvl", -1) >= 0 else (
                float(st_p.median) if st_p is not None else None
            )
            nstars = int(reg_p.number_of_stars) if reg_p is not None and getattr(reg_p, "number_of_stars", -1) >= 0 else None
            if fwhm is not None:
                fwhms.append(fwhm)
            if rnd is not None:
                roundnesses.append(rnd)
            if bg is not None:
                bgs.append(bg)
            frames.append({
                "index": idx,
                "filenum": int(img_p.filenum) if img_p is not None else idx + 1,
                "included": included,
                "fwhm": round(fwhm, 3) if fwhm is not None else None,
                "weightedFwhm": round(wfwhm, 3) if wfwhm is not None else None,
                "roundness": round(rnd, 3) if rnd is not None else None,
                "background": round(bg, 5) if bg is not None else None,
                "stars": nstars,
            })

        summary: Dict[str, Any] = {}
        if fwhms:
            summary["fwhmMedian"] = round(float(np.median(fwhms)), 3)
            summary["fwhmMin"] = round(float(np.min(fwhms)), 3)
            summary["fwhmMax"] = round(float(np.max(fwhms)), 3)
        if roundnesses:
            summary["roundnessMedian"] = round(float(np.median(roundnesses)), 3)
            summary["roundnessMin"] = round(float(np.min(roundnesses)), 3)
        if bgs:
            summary["backgroundMedian"] = round(float(np.median(bgs)), 5)

        return {
            "loaded": True,
            "seqname": sq.seqname,
            "totalFrames": int(sq.number),
            "selectedFrames": int(sq.selnum),
            "referenceFrame": int(sq.reference_image),
            "geometry": {"width": int(sq.rx), "height": int(sq.ry), "channels": int(sq.nb_layers)},
            "exposure": float(sq.exposure),
            "channel": layer,
            "summary": summary,
            "frames": frames,
        }

    def op_sequence_filter(self, args: Dict[str, Any]) -> Dict[str, Any]:
        if not self.siril.is_sequence_loaded():
            raise RuntimeError("No sequence is currently loaded in Siril.")
        include_indices = args.get("includeIndices")
        exclude_indices = args.get("excludeIndices")
        max_fwhm = args.get("maxFwhm")
        min_roundness = args.get("minRoundness")
        max_bg = args.get("maxBackground")

        changed_incl: List[int] = []
        changed_excl: List[int] = []

        if isinstance(include_indices, list) and include_indices:
            idxs = [int(i) for i in include_indices]
            self.siril.set_seq_frame_incl(idxs, True)
            changed_incl.extend(idxs)

        if isinstance(exclude_indices, list) and exclude_indices:
            idxs = [int(i) for i in exclude_indices]
            self.siril.set_seq_frame_incl(idxs, False)
            changed_excl.extend(idxs)

        if any(v is not None for v in (max_fwhm, min_roundness, max_bg)):
            info = self.op_sequence_inspect({"maxFrames": 500})
            to_excl: List[int] = []
            for f in info.get("frames", []):
                if not f.get("included"):
                    continue
                if max_fwhm is not None and f.get("fwhm") is not None and f["fwhm"] > float(max_fwhm):
                    to_excl.append(int(f["index"]))
                elif min_roundness is not None and f.get("roundness") is not None and f["roundness"] < float(min_roundness):
                    to_excl.append(int(f["index"]))
                elif max_bg is not None and f.get("background") is not None and f["background"] > float(max_bg):
                    to_excl.append(int(f["index"]))
            if to_excl:
                self.siril.set_seq_frame_incl(to_excl, False)
                changed_excl.extend(to_excl)

        sq = self.siril.get_seq()
        return {
            "includedIndices": changed_incl,
            "excludedIndices": changed_excl,
            "totalFrames": int(sq.number) if sq else None,
            "selectedFrames": int(sq.selnum) if sq else None,
        }

    def _make_pix2radec(self, height: int, hdict: Dict[str, Any]):
        top_down = _is_top_down_header(hdict)

        def fn(x: float, y: float) -> Optional[Tuple[float, float]]:
            sy = y if top_down else (height - 1.0 - y)
            res = self.siril.pix2radec(float(x), float(sy))
            return (float(res[0]), float(res[1])) if res else None

        return fn

    def _make_radec2pix(self, height: int, hdict: Dict[str, Any]):
        top_down = _is_top_down_header(hdict)

        def fn(ra: float, dec: float) -> Optional[Tuple[float, float]]:
            res = self.siril.radec2pix(float(ra), float(dec))
            if not res:
                return None
            px, py = float(res[0]), float(res[1])
            return (px, py if top_down else (height - 1.0 - py))

        return fn

    # --- Native 32-bit Render & Diagnostics (100% Bifrost Studio Compatible) ---

    def op_native_render(self, args: Dict[str, Any]) -> Dict[str, Any]:
        output_path = str(args.get("outputPath") or "").strip()
        if not output_path:
            raise ValueError("outputPath is required")
        os.makedirs(os.path.dirname(os.path.abspath(output_path)) or ".", exist_ok=True)
        stf = str(args.get("stf") or "auto")
        rect = args.get("rect")
        quality = int(args.get("quality", 90))

        view_ids = args.get("viewIds")
        if isinstance(view_ids, list) and len(view_ids) >= 2:
            labels = list(args.get("labels") or [])
            views: List[Tuple[str, str, np.ndarray]] = []
            stf_overrides: List[Optional[str]] = []
            for idx, vid in enumerate(view_ids[:4]):
                svid = str(vid)
                expanded = os.path.abspath(os.path.expanduser(svid))
                ext = os.path.splitext(expanded)[1].lower()
                is_disk_ref = (
                    not self._is_current_alias(svid)
                    and svid not in self.snapshots
                    and os.path.isfile(expanded)
                    and ext in (".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff")
                )
                if is_disk_ref:
                    chw = metrics.load_reference_chw(expanded)
                    resolved_id = os.path.basename(expanded)
                    stf_overrides.append("asis")
                else:
                    chw, _, resolved_id, _ = self._resolve_view_pixels(svid)
                    stf_overrides.append(None)
                lbl = str(labels[idx]) if idx < len(labels) and labels[idx] else resolved_id
                views.append((resolved_id, lbl, chw))
            max_tile_edge = int(args.get("maxTileEdge") or args.get("maxEdge") or 900)
            columns = args.get("columns")
            plate = metrics.render_compare_plate(
                views,
                output_path,
                stf=stf,
                rect=rect,
                max_tile_edge=max_tile_edge,
                columns=int(columns) if columns is not None else None,
                quality=quality,
                stf_overrides=stf_overrides,
            )
            return {**plate, "outputPath": output_path}

        view_id = args.get("viewId")
        max_edge = int(args.get("maxEdge", 1600))
        chw, _, resolved_id, _ = self._resolve_view_pixels(view_id)
        _, src_h, src_w = chw.shape
        rgb8, crop_rect, stf_mode = metrics.apply_stf_to_uint8(chw, stf=stf, rect=rect, max_edge=max_edge)
        mime_type = metrics.write_encoded_image(rgb8, output_path, quality=quality)
        out_h, out_w = int(rgb8.shape[0]), int(rgb8.shape[1])
        return {
            "viewId": resolved_id,
            "width": out_w,
            "height": out_h,
            "sourceWidth": src_w,
            "sourceHeight": src_h,
            "cropRect": list(crop_rect),
            "stfMode": stf_mode,
            "mimeType": mime_type,
            "warnings": [],
        }

    def op_native_histogram(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_histogram(
            chw,
            resolved_id,
            rect=args.get("rect"),
            include_luminance=bool(args.get("includeLuminance", True)),
        )

    def op_native_noise(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_noise(chw, resolved_id)

    def op_native_noise_spectrum(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        baseline_id = args.get("baselineViewId")
        baseline_chw = None
        resolved_base_id = None
        if baseline_id:
            baseline_chw, _, resolved_base_id, _ = self._resolve_view_pixels(str(baseline_id))
        return metrics.compute_noise_spectrum(
            chw,
            resolved_id,
            rect=args.get("rect"),
            baseline_chw=baseline_chw,
            baseline_view_id=resolved_base_id,
        )

    def op_native_color_spectrum(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_color_spectrum(
            chw,
            resolved_id,
            rect=args.get("rect"),
            reference_path=args.get("referencePath"),
            include_background=bool(args.get("includeBackground", False)),
            target_samples=int(args.get("targetSamples", 120_000)),
        )

    def op_native_diff_audit(self, args: Dict[str, Any]) -> Dict[str, Any]:
        baseline_id = args.get("baselineViewId")
        if not baseline_id:
            raise ValueError("baselineViewId is required for diff_audit")
        cand_chw, _, resolved_cand, _ = self._resolve_view_pixels(args.get("viewId"))
        base_chw, _, resolved_base, _ = self._resolve_view_pixels(str(baseline_id))
        truth_id = args.get("truthViewId")
        truth_chw = None
        resolved_truth = None
        if truth_id:
            truth_chw, _, resolved_truth, _ = self._resolve_view_pixels(str(truth_id))
        return metrics.compute_diff_audit(
            base_chw,
            cand_chw,
            resolved_base,
            resolved_cand,
            rect=args.get("rect"),
            truth_chw=truth_chw,
            truth_id=resolved_truth,
        )

    def op_native_channel_regression(self, args: Dict[str, Any]) -> Dict[str, Any]:
        ref_id = args.get("referenceViewId")
        if not ref_id:
            raise ValueError("referenceViewId is required for channel_regression")
        target_chw, _, resolved_target, _ = self._resolve_view_pixels(args.get("viewId"))
        ref_chw, _, resolved_ref, _ = self._resolve_view_pixels(str(ref_id))
        return metrics.compute_channel_regression(
            target_chw,
            ref_chw,
            resolved_target,
            resolved_ref,
            mode=str(args.get("mode") or "pcs_continuum"),
            rect=args.get("rect"),
            target_samples=int(args.get("targetSamples", 120_000)),
        )

    def op_native_artifact_scan(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_artifact_scan(
            chw,
            resolved_id,
            max_trails=int(args.get("maxTrails", 8)),
            trail_snr_threshold=float(args.get("trailSnrThreshold", 6.0)),
            max_halo_stars=int(args.get("maxHaloStars", 8)),
            max_halo_radius_px=int(args.get("maxHaloRadiusPx", 120)),
        )

    def op_native_gradient(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_gradient(
            chw,
            resolved_id,
            grid_size=int(args.get("gridSize", 5)),
            box_fraction=float(args.get("boxFraction", 0.04)),
        )

    def op_native_neutrality(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_neutrality(
            chw,
            resolved_id,
            mode=str(args.get("mode", "linear")),
            signal_channel=str(args.get("signalChannel", "R")),
            target_samples=int(args.get("targetSamples", 150000)),
        )

    def op_native_psf(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, hdict, resolved_id, is_cur = self._resolve_view_pixels(args.get("viewId"))
        _, h, w = chw.shape
        wcs = metrics.parse_wcs_from_header(hdict, w, h, resolved_id)
        res_arcsec = wcs.get("resolutionArcsecPerPx") if wcs.get("hasSolution") else None

        siril_stars: Optional[List[Dict[str, float]]] = None
        if is_cur:
            try:
                raw_stars = self.siril.get_image_stars()
                if raw_stars:
                    top_down = _is_top_down_header(hdict)
                    converted: List[Dict[str, float]] = []
                    for st in raw_stars:
                        fx = float(getattr(st, "fwhmx", 0.0))
                        fy = float(getattr(st, "fwhmy", 0.0))
                        if fx <= 0.4 or fy <= 0.4 or fx > 30.0 or fy > 30.0:
                            continue
                        sx = float(getattr(st, "xpos", 0.0))
                        sy_raw = float(getattr(st, "ypos", 0.0))
                        sy = sy_raw if top_down else (h - 1.0 - sy_raw)
                        angle = float(getattr(st, "angle", 0.0))
                        if not top_down:
                            angle = -angle
                        amp = float(getattr(st, "A", 0.0))
                        bg = float(getattr(st, "B", 0.0))
                        # Normalize 16-bit star amplitudes if raw image was uint16
                        peak = bg + amp
                        if peak > 2.0:
                            peak /= 65535.0
                            bg /= 65535.0
                        converted.append({
                            "x": sx,
                            "y": sy,
                            "fwhmX": fx,
                            "fwhmY": fy,
                            "thetaDeg": angle,
                            "peak": peak,
                            "background": bg,
                            "flux": max(0.0, amp * fx * fy),
                            "beta": float(getattr(st, "beta", 4.0) or 4.0),
                            "saturated": bool(getattr(st, "has_saturated", False)),
                        })
                    if len(converted) >= 3:
                        siril_stars = converted
            except Exception:
                siril_stars = None

        return metrics.compute_psf(
            chw,
            resolved_id,
            siril_stars=siril_stars,
            resolution_arcsec=res_arcsec,
            psf_type=str(args.get("psfType", "moffat")),
            max_stars=int(args.get("maxStars", 500)),
            radial_profiles=int(args.get("radialProfiles", 5)),
        )

    def op_native_wcs(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, hdict, resolved_id, is_cur = self._resolve_view_pixels(args.get("viewId"))
        _, h, w = chw.shape
        return metrics.parse_wcs_from_header(
            hdict,
            w,
            h,
            resolved_id,
            pix2radec_fn=self._make_pix2radec(h, hdict) if is_cur else None,
            radec2pix_fn=self._make_radec2pix(h, hdict) if is_cur else None,
            pixel_points=args.get("pixelPoints"),
            celestial_points=args.get("celestialPoints"),
        )

    def op_native_catalog_objects(self, args: Dict[str, Any]) -> Dict[str, Any]:
        if bool(args.get("listCatalogs", False)):
            return metrics.query_field_objects_csv(None, "", 0, 0, list_catalogs=True)
        chw, hdict, resolved_id, is_cur = self._resolve_view_pixels(args.get("viewId"))
        _, h, w = chw.shape
        return metrics.query_field_objects_csv(
            chw,
            resolved_id,
            w,
            h,
            pix2radec_fn=self._make_pix2radec(h, hdict) if is_cur else None,
            radec2pix_fn=self._make_radec2pix(h, hdict) if is_cur else None,
            catalogs=args.get("catalogs"),
            include_stars=bool(args.get("includeStars", False)),
            max_magnitude=args.get("maxMagnitude"),
            min_diameter_arcmin=args.get("minDiameterArcmin"),
            max_objects=int(args.get("maxObjects", 80)),
            margin_px=float(args.get("includeOutsideMarginPx", 0.0)),
            render_annotated_path=args.get("renderAnnotatedPath"),
            stf=str(args.get("stf") or "auto"),
            max_edge=int(args.get("maxEdge", 2000)),
            quality=int(args.get("quality", 92)),
        )

    def op_bridge_shutdown(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        self.stopping = True
        self.shutdown_event.set()
        return {"stopping": True, "instanceId": self.instance_id}

    def dispatch(self, operation: str, args: Dict[str, Any]) -> Dict[str, Any]:
        table = {
            "image.list": self.op_image_list,
            "image.describe": self.op_image_describe,
            "image.open": self.op_image_open,
            "image.save": self.op_image_save,
            "snapshot.list": self.op_snapshot_list,
            "snapshot.create": self.op_snapshot_create,
            "snapshot.restore": self.op_snapshot_restore,
            "snapshot.delete": self.op_snapshot_delete,
            "siril.command": self.op_siril_command,
            "siril.pipeline": self.op_siril_pipeline,
            "siril.python": self.op_siril_python,
            "siril.cd": self.op_siril_cd,
            "history.get": self.op_history_get,
            "history.seek": self.op_history_seek,
            "history.undo": self.op_history_undo,
            "history.redo": self.op_history_redo,
            "history.save_undo": self.op_history_save_undo,
            "roi.get": self.op_roi_get,
            "roi.set": self.op_roi_set,
            "display.sync_stf": self.op_display_sync_stf,
            "sequence.inspect": self.op_sequence_inspect,
            "sequence.filter": self.op_sequence_filter,
            "native.image.render": self.op_native_render,
            "native.image.histogram": self.op_native_histogram,
            "native.image.noise": self.op_native_noise,
            "native.image.noise_spectrum": self.op_native_noise_spectrum,
            "native.image.color_spectrum": self.op_native_color_spectrum,
            "native.image.diff_audit": self.op_native_diff_audit,
            "native.image.channel_regression": self.op_native_channel_regression,
            "native.image.artifact_scan": self.op_native_artifact_scan,
            "native.image.gradient": self.op_native_gradient,
            "native.image.neutrality": self.op_native_neutrality,
            "native.image.psf": self.op_native_psf,
            "native.image.wcs": self.op_native_wcs,
            "native.image.catalog_objects": self.op_native_catalog_objects,
            "bridge.shutdown": self.op_bridge_shutdown,
        }
        fn = table.get(operation)
        if fn is None:
            raise KeyError(f"UNKNOWN_OPERATION: {operation}")
        return fn(args)


class BifrostSirilServer:
    """NDJSON bifrost/2 Unix Domain Socket server with request queuing and out-of-band status."""

    def __init__(self, core: SirilBridgeCore) -> None:
        self.core = core
        self._sock: Optional[socket.socket] = None
        self._work_q: "queue.Queue[Tuple[str, str, Dict[str, Any], Optional[socket.socket], threading.Lock]]" = queue.Queue()
        self._worker_thread = threading.Thread(target=self._worker_loop, daemon=True)

    def _send_json(self, conn: socket.socket, lock: threading.Lock, obj: Dict[str, Any]) -> None:
        payload = (json.dumps(obj, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")
        with lock:
            conn.sendall(payload)

    def _worker_loop(self) -> None:
        while not self.core.shutdown_event.is_set():
            try:
                req_id, op, args, conn, send_lock = self._work_q.get(timeout=0.25)
            except queue.Empty:
                continue

            with self.core._jobs_lock:
                job = self.core._jobs.get(req_id)
                if job and job.get("state") == "cancelled":
                    continue
                if job:
                    job["state"] = "running"

            self.core.state = "executing"
            self.core.active_id = req_id
            started = False
            try:
                if op not in SUPPORTED_OPERATIONS:
                    resp = {
                        "type": "response",
                        "protocol": BIFROST_PROTOCOL,
                        "id": req_id,
                        "outcome": "failed",
                        "execution": "not_started",
                        "error": {"code": "UNKNOWN_OPERATION", "message": f"Unsupported Siril operation: {op}"},
                    }
                else:
                    started = True
                    data = self.core.dispatch(op, args)
                    resp = {
                        "type": "response",
                        "protocol": BIFROST_PROTOCOL,
                        "id": req_id,
                        "outcome": "succeeded",
                        "execution": "finished",
                        "data": data,
                    }
            except Exception as exc:
                code = "SIRIL_COMMAND_FAILED" if "CommandError" in type(exc).__name__ else "SIRIL_OPERATION_FAILED"
                if isinstance(exc, FileNotFoundError):
                    code = "FILE_NOT_FOUND"
                elif isinstance(exc, ValueError):
                    code = "INVALID_ARGUMENTS"
                resp = {
                    "type": "response",
                    "protocol": BIFROST_PROTOCOL,
                    "id": req_id,
                    "outcome": "failed",
                    "execution": "finished" if started else "not_started",
                    "error": {"code": code, "message": str(exc)},
                }
            finally:
                self.core.state = "idle"
                self.core.active_id = ""

            with self.core._jobs_lock:
                if req_id in self.core._jobs:
                    self.core._jobs[req_id]["state"] = "completed"
                    self.core._jobs[req_id]["result"] = resp

            if conn is not None:
                try:
                    self._send_json(conn, send_lock, resp)
                except OSError:
                    pass

    def _handle_client(self, conn: socket.socket) -> None:
        send_lock = threading.Lock()
        try:
            hello = {"type": "hello", **self.core.runtime_info()}
            self._send_json(conn, send_lock, hello)

            buf = b""
            while not self.core.shutdown_event.is_set():
                conn.settimeout(1.0)
                try:
                    chunk = conn.recv(65536)
                except socket.timeout:
                    continue
                if not chunk:
                    break
                buf += chunk
                while b"\n" in buf:
                    raw_line, buf = buf.split(b"\n", 1)
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line:
                        continue
                    try:
                        msg = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    self._handle_message(msg, conn, send_lock)
        except OSError:
            pass
        finally:
            try:
                conn.close()
            except OSError:
                pass

    def _handle_message(self, msg: Dict[str, Any], conn: socket.socket, send_lock: threading.Lock) -> None:
        mtype = msg.get("type", "request")
        req_id = str(msg.get("id") or "")

        if mtype == "status":
            consume = bool(msg.get("consume", False))
            with self.core._jobs_lock:
                job = self.core._jobs.get(req_id)
                if job is None:
                    st_resp: Dict[str, Any] = {
                        "type": "status_response",
                        "id": req_id,
                        "state": "not_found",
                        "runtime": self.core.runtime_info(),
                    }
                else:
                    st_resp = {
                        "type": "status_response",
                        "id": req_id,
                        "state": job["state"],
                        "runtime": self.core.runtime_info(),
                    }
                    if "result" in job:
                        st_resp["result"] = job["result"]
                    if consume and job["state"] == "completed":
                        self.core._jobs.pop(req_id, None)
            self._send_json(conn, send_lock, st_resp)
            return

        if mtype == "cancel":
            with self.core._jobs_lock:
                job = self.core._jobs.get(req_id)
                if job is None:
                    cancelled, jstate = False, "not_found"
                elif job["state"] == "pending":
                    job["state"] = "cancelled"
                    cancelled, jstate = True, "cancelled"
                else:
                    cancelled, jstate = False, job["state"]
            self._send_json(conn, send_lock, {
                "type": "cancel_response",
                "id": req_id,
                "cancelled": cancelled,
                "state": jstate,
            })
            return

        # Request or async Submit
        session_id = msg.get("sessionId")
        if session_id and session_id != self.core.session_id:
            self._send_json(conn, send_lock, {
                "type": "response",
                "protocol": BIFROST_PROTOCOL,
                "id": req_id,
                "outcome": "failed",
                "execution": "not_started",
                "error": {"code": "SESSION_MISMATCH", "message": f"Session {session_id} does not match active {self.core.session_id}"},
            })
            return

        op = str(msg.get("operation") or "")
        args = msg.get("arguments") if isinstance(msg.get("arguments"), dict) else {}
        is_submit = mtype == "submit"
        with self.core._jobs_lock:
            self.core._jobs[req_id] = {"state": "pending"}
            # Prune old completed jobs beyond 128
            if len(self.core._jobs) > 128:
                for old_k in list(self.core._jobs.keys())[:-128]:
                    if self.core._jobs[old_k].get("state") == "completed":
                        self.core._jobs.pop(old_k, None)

        if is_submit:
            self._send_json(conn, send_lock, {
                "type": "accepted",
                "protocol": BIFROST_PROTOCOL,
                "id": req_id,
                "sessionId": self.core.session_id,
            })
            self._work_q.put((req_id, op, args, None, send_lock))
        else:
            self._work_q.put((req_id, op, args, conn, send_lock))

    def _write_descriptor(self) -> None:
        os.makedirs(os.path.dirname(self.core.descriptor_path), exist_ok=True)
        tmp = self.core.descriptor_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.core.runtime_info(), f, indent=2)
        os.replace(tmp, self.core.descriptor_path)

    def cleanup(self) -> None:
        self.core.stopping = True
        self.core.shutdown_event.set()
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
            self._sock = None
        if os.name != "nt":
            try:
                if os.path.exists(self.core.endpoint):
                    os.unlink(self.core.endpoint)
            except OSError:
                pass
        try:
            if os.path.exists(self.core.descriptor_path):
                os.unlink(self.core.descriptor_path)
        except OSError:
            pass

    def _serve_windows_pipe(self) -> None:
        os.makedirs(os.path.dirname(self.core.descriptor_path), exist_ok=True)
        # Create the first pipe instance BEFORE publishing readiness so immediate connects never race.
        pending_handle = _win_create_pipe_instance(self.core.endpoint)
        connect_event = _kernel32.CreateEventW(None, True, False, None)
        self._write_descriptor()
        self._worker_thread.start()

        self.core._log(
            f"BIFROST_SIRIL_READY mode={self.core.mode} instance={self.core.instance_id} endpoint={self.core.endpoint}",
            ok=True,
        )
        print(f"BIFROST_SIRIL_READY {json.dumps(self.core.runtime_info())}", flush=True)

        last_health_check = time.monotonic()
        try:
            while not self.core.shutdown_event.is_set():
                if pending_handle is None:
                    pending_handle = _win_create_pipe_instance(self.core.endpoint)
                _kernel32.ResetEvent(connect_event)
                ov = _OVERLAPPED()
                ov.hEvent = connect_event
                connected = False
                ok = _kernel32.ConnectNamedPipe(pending_handle, ctypes.byref(ov))
                if ok:
                    connected = True
                else:
                    err = ctypes.get_last_error()
                    if err == _ERROR_PIPE_CONNECTED:
                        connected = True
                    elif err == _ERROR_IO_PENDING:
                        while not self.core.shutdown_event.is_set():
                            wait_res = _kernel32.WaitForSingleObject(connect_event, 500)
                            if wait_res == _WAIT_OBJECT_0:
                                dummy = wintypes.DWORD(0)
                                if _kernel32.GetOverlappedResult(pending_handle, ctypes.byref(ov), ctypes.byref(dummy), False):
                                    connected = True
                                break
                            if wait_res == _WAIT_TIMEOUT:
                                now = time.monotonic()
                                if now - last_health_check >= 5.0:
                                    last_health_check = now
                                    if self.core.state == "idle":
                                        try:
                                            self.core.siril.get_siril_wd()
                                        except Exception:
                                            self.core.shutdown_event.set()
                                            break
                                continue
                            break
                        if not connected:
                            _kernel32.CancelIoEx(pending_handle, ctypes.byref(ov))
                            dummy = wintypes.DWORD(0)
                            _kernel32.GetOverlappedResult(pending_handle, ctypes.byref(ov), ctypes.byref(dummy), True)
                    else:
                        _kernel32.CloseHandle(pending_handle)
                        pending_handle = None
                        time.sleep(0.1)
                        continue

                if connected and not self.core.shutdown_event.is_set():
                    client_handle = pending_handle
                    pending_handle = None
                    conn = _WinNamedPipeConn(client_handle)
                    t = threading.Thread(target=self._handle_client, args=(conn,), daemon=True)
                    t.start()
        finally:
            if pending_handle is not None:
                try:
                    _kernel32.CancelIoEx(pending_handle, None)
                    _kernel32.CloseHandle(pending_handle)
                except Exception:
                    pass
            if connect_event:
                try:
                    _kernel32.CloseHandle(connect_event)
                except Exception:
                    pass
            self.cleanup()

    def serve_forever(self) -> None:
        if os.name == "nt":
            self._serve_windows_pipe()
            return
        os.makedirs(os.path.dirname(self.core.endpoint), exist_ok=True)
        if os.path.exists(self.core.endpoint):
            try:
                os.unlink(self.core.endpoint)
            except OSError:
                pass

        self._sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._sock.bind(self.core.endpoint)
        os.chmod(self.core.endpoint, 0o600)
        self._sock.listen(16)
        self._sock.settimeout(0.5)
        self._write_descriptor()
        self._worker_thread.start()

        self.core._log(
            f"BIFROST_SIRIL_READY mode={self.core.mode} instance={self.core.instance_id} endpoint={self.core.endpoint}",
            ok=True,
        )
        print(f"BIFROST_SIRIL_READY {json.dumps(self.core.runtime_info())}", flush=True)

        last_health_check = time.monotonic()
        try:
            while not self.core.shutdown_event.is_set():
                try:
                    conn, _ = self._sock.accept()
                    t = threading.Thread(target=self._handle_client, args=(conn,), daemon=True)
                    t.start()
                except socket.timeout:
                    # Periodically check that Siril host IPC socket is still alive so bridge exits cleanly if Siril closes.
                    now = time.monotonic()
                    if now - last_health_check >= 5.0:
                        last_health_check = now
                        if self.core.state == "idle":
                            try:
                                self.core.siril.get_siril_wd()
                            except Exception:
                                break
                except OSError:
                    break
        finally:
            self.cleanup()


def main() -> int:
    if _sirilpy is None:
        print(f"Bifrost Siril Bridge requires sirilpy (Siril >= 1.4.0): {_SIRILPY_IMPORT_ERROR}", file=sys.stderr)
        return 1

    siril = _sirilpy.SirilInterface()
    if not siril.connect():
        print("Failed to connect to running Siril instance via sirilpy.", file=sys.stderr)
        return 1

    is_cli = bool(siril.is_cli())
    home_dir = resolve_siril_home()
    slot_env = os.environ.get("BIFROST_SIRIL_SLOT", "").strip()
    preferred_slot = int(slot_env) if slot_env.isdigit() and int(slot_env) > 0 else None
    slot = choose_slot(home_dir, preferred_slot, is_cli=is_cli)

    wd_env = os.environ.get("BIFROST_SIRIL_WD", "").strip()
    if wd_env and os.path.isdir(wd_env):
        try:
            siril.cmd("cd", _quote_siril_arg(wd_env))
        except Exception:
            pass

    core = SirilBridgeCore(siril, home_dir=home_dir, instance_id=slot, is_cli=is_cli)
    server = BifrostSirilServer(core)
    atexit.register(server.cleanup)

    def _on_signal(_signum: int, _frame: Any) -> None:
        core.stopping = True
        core.shutdown_event.set()

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)

    try:
        server.serve_forever()
    finally:
        server.cleanup()
        try:
            siril.disconnect()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
