#!/usr/bin/env python3
"""Bifrost Seti Astro Suite Pro (SASpro 2.x) Bridge — Zero-click Live GUI bifrost/2 IPC runtime.

Original MITNC-1.0-licensed Bifrost bridge that runs inside Seti Astro Suite Pro 2.0+'s
embedded Python 3.12 + PyQt6 runtime:
- Zero-click auto-attach: `SetiAstroSuitePro --run-script bifrost_saspro_bridge.py`
  invokes `run(ctx)`, attaches a persistent QTimer + local IPC socket onto `ctx.app`,
  and returns immediately (exit 0) so SASpro stays responsive and never holds the
  single-script execution lock.
- Manual launch: also runnable from SASpro's Scripts menu via `Bifrost_Bridge.py`.

Speaks the `bifrost/2` NDJSON stream protocol over Unix Domain Socket (macOS/Linux)
or overlapped Windows Named Pipe, sharing Bifrost's 32-bit scientific diagnostics
(`siril_metrics.py`), lossless 32-bit snapshots, dynamic tool discovery across
`COMMAND_REGISTRY` and `tool_registry.TOOLS`, and modal-safe execution on the Qt GUI thread.
"""

from __future__ import annotations

import atexit
import collections
import contextlib
import difflib
import fnmatch
import io
import json
import os
import queue
import re
import socket
import sys
import threading
import time
import traceback
import uuid
from typing import Any, Dict, List, Optional, Tuple

_HERE = os.path.dirname(os.path.abspath(__file__))
_SIRIL_RUNTIME = os.path.join(os.path.dirname(_HERE), "siril")
for _p in (_HERE, _SIRIL_RUNTIME):
    if os.path.isdir(_p) and _p not in sys.path:
        sys.path.insert(0, _p)

import importlib
import numpy as np
import siril_metrics as metrics
try:
    metrics = importlib.reload(metrics)
except Exception:
    pass

try:
    from PyQt6.QtCore import QTimer  # type: ignore
    from PyQt6.QtWidgets import QMessageBox  # type: ignore
except Exception:  # pragma: no cover
    QTimer = None
    QMessageBox = None


BIFROST_PROTOCOL = "bifrost/2"
BIFROST_VERSION = "0.2.0.3"
BIFROST_BUILD_ID = "saspro-py-0.2.2"

SUPPORTED_OPERATIONS = [
    "image.list",
    "image.describe",
    "image.open",
    "image.save",
    "image.clone",
    "image.manage",
    "mask.set",
    "snapshot.list",
    "snapshot.create",
    "snapshot.restore",
    "snapshot.delete",
    "history.get",
    "history.seek",
    "saspro.tools.list",
    "saspro.tool.run",
    "saspro.pipeline",
    "saspro.python",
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


def _hex_fnv1a_64(text: str) -> str:
    h = 14695981039346656037
    prime = 1099511628211
    mask = 0xFFFFFFFFFFFFFFFF
    for byte in text.encode("utf-8"):
        h ^= byte
        h = (h * prime) & mask
    return f"{h:016x}"


def resolve_saspro_home() -> str:
    configured = os.environ.get("BIFROST_SASPRO_HOME", "").strip()
    if configured:
        return os.path.abspath(os.path.expanduser(configured))
    base = os.environ.get("BIFROST_HOME", "").strip()
    if base:
        return os.path.join(os.path.abspath(os.path.expanduser(base)), "saspro")
    return os.path.join(os.path.expanduser("~"), ".bifrost", "saspro")


def instance_endpoint(home_dir: str, instance_id: int) -> str:
    instances_dir = os.path.abspath(os.path.join(home_dir, "instances"))
    if os.name == "nt":
        return f"\\\\.\\pipe\\bifrost-{_hex_fnv1a_64(instances_dir)}-{instance_id}"
    candidate = os.path.abspath(os.path.join(instances_dir, f"{instance_id}.sock"))
    if len(candidate.encode("utf-8")) > 103:
        return f"/tmp/bf-{_hex_fnv1a_64(instances_dir)}-{instance_id}.sock"
    return candidate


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
            return ctypes.get_last_error() == 121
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
                    for fn in (_kernel32.CancelIoEx, _kernel32.DisconnectNamedPipe, _kernel32.CloseHandle):
                        try:
                            fn(h, None) if fn is _kernel32.CancelIoEx else fn(h)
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


def _is_socket_live(sock_path: str) -> bool:
    if os.name == "nt":
        return _win_pipe_exists(sock_path)
    if not os.path.exists(sock_path):
        return False
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.settimeout(0.25)
        s.connect(sock_path)
        return True
    except OSError:
        return False
    finally:
        try:
            s.close()
        except OSError:
            pass


def choose_slot(home_dir: str, preferred_slot: Optional[int]) -> int:
    instances_dir = os.path.join(home_dir, "instances")
    os.makedirs(instances_dir, exist_ok=True)
    if preferred_slot is not None and preferred_slot > 0:
        return preferred_slot
    for slot in range(1, 51):
        ep = instance_endpoint(home_dir, slot)
        if not _is_socket_live(ep):
            return slot
    return 1


def _safe_id(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", name.strip())
    return cleaned.strip("._-") or "snapshot"


def _json_safe(value: Any, depth: int = 0) -> Any:
    if depth > 6:
        return str(value)
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        return value if np.isfinite(value) else None
    if isinstance(value, (np.floating, np.integer)):
        py_val = value.item()
        if isinstance(py_val, float) and not np.isfinite(py_val):
            return None
        return py_val
    if isinstance(value, np.bool_):
        return bool(value)
    if isinstance(value, np.ndarray):
        if value.size <= 32:
            return _json_safe(value.tolist(), depth + 1)
        return {"ndarrayShape": list(value.shape), "dtype": str(value.dtype)}
    if isinstance(value, dict):
        return {str(k): _json_safe(v, depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_json_safe(v, depth + 1) for v in value]
    return str(value)


def _header_to_dict(hdr: Any) -> Dict[str, Any]:
    """Convert astropy.io.fits.Header, dict, or raw FITS header text into a clean JSON dict."""
    if hdr is None:
        return {}
    if isinstance(hdr, dict):
        return {str(k).upper(): _json_safe(v) for k, v in hdr.items() if str(k).upper() not in ("COMMENT", "HISTORY", "")}
    if hasattr(hdr, "cards"):
        out: Dict[str, Any] = {}
        try:
            for card in hdr.cards:
                key = str(card.keyword).strip().upper()
                if not key or key in ("COMMENT", "HISTORY", ""):
                    continue
                val = card.value
                if isinstance(val, (bool, int, float, str)) or val is None:
                    out[key] = _json_safe(val)
                else:
                    out[key] = str(val)
            return out
        except Exception:
            pass
    if isinstance(hdr, str):
        out = {}
        for line in hdr.splitlines():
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
    return {}


@contextlib.contextmanager
def _suppress_qt_dialogs():
    """Prevent Qt QMessageBox modals from deadlocking automated tool execution on the GUI thread."""
    dialogs: List[Dict[str, str]] = []
    if QMessageBox is None:
        yield dialogs
        return

    originals: Dict[str, Any] = {}
    methods = ("information", "warning", "critical", "question", "about")
    ok_btn = getattr(QMessageBox.StandardButton, "Ok", 1024)
    yes_btn = getattr(QMessageBox.StandardButton, "Yes", 16384)

    def _make_stub(kind: str):
        def _stub(_parent=None, title="", text="", *_args, **_kwargs):
            dialogs.append({"kind": kind, "title": str(title), "text": str(text)})
            return yes_btn if kind == "question" else ok_btn
        return _stub

    for m in methods:
        if hasattr(QMessageBox, m):
            originals[m] = getattr(QMessageBox, m)
            setattr(QMessageBox, m, staticmethod(_make_stub(m)))
    try:
        yield dialogs
    finally:
        for m, orig in originals.items():
            setattr(QMessageBox, m, orig)


class SnapshotEntry:
    def __init__(
        self,
        id: str,
        label: str,
        source_view_id: str,
        file_path: str,
        meta_path: str,
        width: int,
        height: int,
        channels: int,
        has_wcs: bool,
        created_at: float,
        header_dict: Dict[str, Any],
        wcs_header_str: Optional[str] = None,
        note: Optional[str] = None,
    ) -> None:
        self.id = id
        self.label = label
        self.source_view_id = source_view_id
        self.file_path = file_path
        self.meta_path = meta_path
        self.width = width
        self.height = height
        self.channels = channels
        self.has_wcs = has_wcs
        self.created_at = created_at
        self.header_dict = header_dict
        self.wcs_header_str = wcs_header_str
        self.note = note


class SasproBridgeCore:
    """GUI-thread dispatcher owning SASpro ScriptContext, snapshots, dynamic tools, and 32-bit metrics."""

    def __init__(self, ctx: Any, home_dir: str, instance_id: int) -> None:
        self.ctx = ctx
        self.app = ctx.app
        self.dm = ctx.app.doc_manager
        self.home_dir = home_dir
        self.instance_id = instance_id
        self.mode = "gui"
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

        self.snapshots: "collections.OrderedDict[str, SnapshotEntry]" = collections.OrderedDict()
        self._pixel_cache: "collections.OrderedDict[str, np.ndarray]" = collections.OrderedDict()
        self._max_pixel_cache = 8

        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._jobs_lock = threading.Lock()

        self.saspro_title = ""
        try:
            if hasattr(self.app, "windowTitle"):
                self.saspro_title = str(self.app.windowTitle() or "")
        except Exception:
            pass

    def runtime_info(self) -> Dict[str, Any]:
        return {
            "protocol": BIFROST_PROTOCOL,
            "runtime": "Bifrost",
            "engine": "saspro",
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

    def _log(self, msg: str) -> None:
        try:
            if hasattr(self.ctx, "log"):
                self.ctx.log(f"[Bifrost] {msg}")
        except Exception:
            pass

    def _cache_put(self, key: str, chw: np.ndarray) -> None:
        self._pixel_cache.pop(key, None)
        self._pixel_cache[key] = chw
        while len(self._pixel_cache) > self._max_pixel_cache:
            self._pixel_cache.popitem(last=False)

    # --- Document & View Helpers ---

    def _all_image_docs(self) -> List[Any]:
        docs = []
        for d in list(self.dm.all_documents() or []):
            img = getattr(d, "image", None)
            if img is not None:
                docs.append(d)
        return docs

    def _doc_id_map(self) -> List[Tuple[str, Any]]:
        """Assign stable, unique human-readable IDs to every open ImageDocument."""
        docs = self._all_image_docs()
        name_counts: Dict[str, int] = {}
        for d in docs:
            nm = str(d.display_name() or d.uid)
            name_counts[nm] = name_counts.get(nm, 0) + 1
        out: List[Tuple[str, Any]] = []
        used: set[str] = set()
        for d in docs:
            nm = str(d.display_name() or d.uid)
            uid_s = str(d.uid)
            cand = nm if name_counts[nm] == 1 else f"{nm}#{uid_s[:6]}"
            if cand in used:
                cand = f"{nm}#{uid_s}"
            used.add(cand)
            out.append((cand, d))
        return out

    def _id_for_doc(self, doc: Any) -> str:
        for vid, d in self._doc_id_map():
            if d is doc or str(getattr(d, "uid", "")) == str(getattr(doc, "uid", "")):
                return vid
        return str(doc.display_name() or doc.uid)

    def _active_doc(self) -> Optional[Any]:
        try:
            d = self.dm.get_active_document()
            if d is not None and getattr(d, "image", None) is not None:
                return d
        except Exception:
            pass
        docs = self._all_image_docs()
        return docs[0] if docs else None

    def _resolve_doc(self, view_id: Optional[str]) -> Optional[Any]:
        if not view_id or view_id in ("current", "active"):
            return self._active_doc()
        pairs = self._doc_id_map()
        # 1. Exact assigned ID
        for vid, d in pairs:
            if vid == view_id:
                return d
        # 2. Exact UID
        for _vid, d in pairs:
            if str(d.uid) == view_id:
                return d
        # 3. Exact display_name
        for _vid, d in pairs:
            if str(d.display_name() or "") == view_id:
                return d
        # 4. Case-insensitive display_name / assigned ID
        low = view_id.lower()
        for vid, d in pairs:
            if vid.lower() == low or str(d.display_name() or "").lower() == low:
                return d
        return None

    def _is_degenerate_astropy_wcs(self, wcs_obj: Any, fits_dict: Dict[str, Any]) -> bool:
        """Detect Astropy's placeholder identity WCS (CDELT=(1,1), CRPIX=(0,0)) synthesized when FITS lacks CD/CDELT."""
        if wcs_obj is None or not getattr(wcs_obj, "has_celestial", False):
            return True
        has_real_scale_kw = any(k in fits_dict for k in ("CD1_1", "CD1_2", "CDELT1", "PC1_1"))
        if has_real_scale_kw:
            return False
        try:
            cdelt = getattr(wcs_obj.wcs, "cdelt", None)
            crpix = getattr(wcs_obj.wcs, "crpix", None)
            has_cd = getattr(wcs_obj.wcs, "has_cd", lambda: False)()
            if not has_cd and cdelt is not None and len(cdelt) >= 2:
                if abs(abs(float(cdelt[0])) - 1.0) < 1e-6 and abs(abs(float(cdelt[1])) - 1.0) < 1e-6:
                    if crpix is None or (abs(float(crpix[0])) < 1e-6 and abs(float(crpix[1])) < 1e-6):
                        return True
        except Exception:
            pass
        return False

    def _doc_header_and_wcs(self, doc: Any) -> Tuple[Dict[str, Any], Any]:
        meta = getattr(doc, "metadata", None) or {}
        fits_dict = _header_to_dict(meta.get("fits_header"))
        hdict = _header_to_dict(meta.get("wcs_header"))
        wcs_obj = meta.get("wcs")
        if wcs_obj is None:
            raw_hdr = meta.get("wcs_header") or meta.get("fits_header")
            if raw_hdr is not None and ("CRVAL1" in fits_dict or "CRVAL1" in hdict):
                try:
                    from astropy.wcs import WCS  # type: ignore
                    w = WCS(raw_hdr, naxis=2)
                    if getattr(w, "has_celestial", False):
                        wcs_obj = w
                except Exception:
                    wcs_obj = None
        if self._is_degenerate_astropy_wcs(wcs_obj, fits_dict):
            wcs_obj = None
            merged = dict(fits_dict)
            for k in ("CDELT1", "CDELT2", "CRPIX1", "CRPIX2"):
                if k not in fits_dict:
                    merged.pop(k, None)
            return merged, None
        merged = {**fits_dict, **hdict}
        try:
            wcs_hdr_dict = _header_to_dict(wcs_obj.to_header())
            merged = {**merged, **wcs_hdr_dict}
        except Exception:
            pass
        return merged, wcs_obj

    def _make_wcs_transforms(self, wcs_obj: Any):
        if wcs_obj is None or not getattr(wcs_obj, "has_celestial", False):
            return None, None

        def _pix2radec(x: float, y: float) -> Optional[Tuple[float, float]]:
            try:
                ra, dec = wcs_obj.pixel_to_world_values(float(x), float(y))
                ra_f, dec_f = float(ra), float(dec)
                if np.isfinite(ra_f) and np.isfinite(dec_f):
                    return ra_f, dec_f
            except Exception:
                pass
            return None

        def _radec2pix(ra: float, dec: float) -> Optional[Tuple[float, float]]:
            try:
                x, y = wcs_obj.world_to_pixel_values(float(ra), float(dec))
                xf, yf = float(x), float(y)
                if np.isfinite(xf) and np.isfinite(yf):
                    return xf, yf
            except Exception:
                pass
            return None

        return _pix2radec, _radec2pix

    def _doc_summary(self, vid: str, doc: Any, active_doc: Optional[Any]) -> Dict[str, Any]:
        arr = np.asarray(doc.image)
        if arr.ndim == 2:
            h, w, c = int(arr.shape[0]), int(arr.shape[1]), 1
        else:
            h, w, c = int(arr.shape[0]), int(arr.shape[1]), int(arr.shape[2])
        meta = getattr(doc, "metadata", None) or {}
        hdict, wcs_obj = self._doc_header_and_wcs(doc)
        has_wcs = bool(
            (wcs_obj is not None and getattr(wcs_obj, "has_celestial", False))
            or (hdict.get("CRVAL1") is not None and (hdict.get("CD1_1") is not None or hdict.get("CDELT1") is not None))
        )
        is_active = active_doc is not None and (doc is active_doc or str(doc.uid) == str(active_doc.uid))
        has_mask = False
        try:
            has_mask = doc.get_active_mask() is not None
        except Exception:
            pass
        return {
            "id": vid,
            "uid": str(doc.uid),
            "displayName": str(doc.display_name() or vid),
            "isCurrent": is_active,
            "isActive": is_active,
            "visible": True,
            "filePath": str(meta.get("file_path")) if meta.get("file_path") else None,
            "geometry": {"width": w, "height": h, "channels": c},
            "sample": {"bits": 32, "floatingPoint": True, "color": c >= 3},
            "astrometry": {"hasSolution": has_wcs},
            "hasMask": has_mask,
            "canUndo": bool(doc.can_undo()) if hasattr(doc, "can_undo") else False,
            "canRedo": bool(doc.can_redo()) if hasattr(doc, "can_redo") else False,
            "views": [{"id": vid, "kind": "main"}],
        }

    def _resolve_view_pixels(self, view_id: Optional[str]) -> Tuple[np.ndarray, Dict[str, Any], Any, str, bool]:
        """Resolve open doc or snapshot ID to (float32 CHW top-down, header_dict, wcs_obj, resolved_id, is_doc)."""
        # Prefer open document match first (unless exact snapshot match when explicit non-current)
        if view_id and view_id in self.snapshots and self._resolve_doc(view_id) is None:
            snap = self.snapshots[view_id]
            cached = self._pixel_cache.get(view_id)
            if cached is None:
                arr = np.load(snap.file_path, allow_pickle=False)
                cached = metrics.normalize_hwc_pixels(arr, top_down=True)
                self._cache_put(view_id, cached)
            wcs_obj = None
            if snap.wcs_header_str:
                try:
                    from astropy.io import fits  # type: ignore
                    from astropy.wcs import WCS  # type: ignore
                    hdr = fits.Header.fromstring(snap.wcs_header_str, sep="\n")
                    w = WCS(hdr, naxis=2)
                    if getattr(w, "has_celestial", False):
                        wcs_obj = w
                except Exception:
                    wcs_obj = None
            return cached, snap.header_dict, wcs_obj, snap.id, False

        doc = self._resolve_doc(view_id)
        if doc is not None:
            chw = metrics.normalize_hwc_pixels(doc.image, top_down=True)
            hdict, wcs_obj = self._doc_header_and_wcs(doc)
            return chw, hdict, wcs_obj, self._id_for_doc(doc), True

        if view_id and view_id in self.snapshots:
            snap = self.snapshots[view_id]
            arr = np.load(snap.file_path, allow_pickle=False)
            chw = metrics.normalize_hwc_pixels(arr, top_down=True)
            return chw, snap.header_dict, None, snap.id, False

        raise RuntimeError(
            f"Unknown Seti Astro Suite Pro view or snapshot '{view_id or 'current'}'. "
            "Use list_open_images to inspect open documents or open_image to load a file."
        )

    # --- Tool Introspection Helpers ---

    def _load_tool_catalog(self) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        from setiastro.saspro.ops import commands, tool_registry  # type: ignore
        try:
            import setiastro.saspro.tool_cores  # type: ignore  # noqa: F401
        except Exception:
            pass
        return dict(getattr(commands, "COMMAND_REGISTRY", {}) or {}), dict(getattr(tool_registry, "TOOLS", {}) or {})

    def _serialize_param(self, p: Any) -> Dict[str, Any]:
        info: Dict[str, Any] = {
            "key": str(getattr(p, "key", "")),
            "type": str(getattr(p, "type", "any")),
            "default": _json_safe(getattr(p, "default", None)),
        }
        help_text = getattr(p, "help", None) or getattr(p, "desc", None)
        if help_text:
            info["help"] = str(help_text)
        if getattr(p, "min", None) is not None:
            info["min"] = _json_safe(p.min)
        if getattr(p, "max", None) is not None:
            info["max"] = _json_safe(p.max)
        choices = getattr(p, "choices", None) or getattr(p, "enum", None)
        if choices:
            info["choices"] = _json_safe(list(choices))
        if getattr(p, "required", False):
            info["required"] = True
        return info

    def _serialize_tool_entry(self, tool_id: str, cmd_spec: Any, core_spec: Any, include_params: bool = False) -> Dict[str, Any]:
        source = "both" if (cmd_spec is not None and core_spec is not None) else ("command_registry" if cmd_spec is not None else "tool_registry")
        name = str(getattr(core_spec, "name", None) or getattr(cmd_spec, "name", None) or tool_id)
        summary = str(getattr(core_spec, "summary", None) or getattr(cmd_spec, "summary", None) or getattr(cmd_spec, "notes", None) or "")
        aliases_raw = list(getattr(core_spec, "aliases", None) or []) + list(getattr(cmd_spec, "aliases", None) or [])
        aliases = sorted({str(a) for a in aliases_raw if a and str(a) != tool_id})
        entry: Dict[str, Any] = {
            "id": tool_id,
            "name": name,
            "source": source,
            "group": str(getattr(core_spec, "kind", None) or getattr(cmd_spec, "group", None) or getattr(cmd_spec, "category", None) or "general"),
            "summary": summary[:280],
            "aliases": aliases,
        }
        if core_spec is not None:
            entry["honorsMask"] = bool(getattr(core_spec, "honors_mask", False))
            entry["supportsLinear"] = bool(getattr(core_spec, "supports_linear", True))
            entry["supportsNonlinear"] = bool(getattr(core_spec, "supports_nonlinear", True))
            entry["supportsMono"] = bool(getattr(core_spec, "supports_mono", True))
            entry["supportsRgb"] = bool(getattr(core_spec, "supports_rgb", True))
            try:
                defaults_fn = getattr(core_spec, "defaults", None)
                if callable(defaults_fn):
                    entry["defaults"] = _json_safe(defaults_fn())
            except Exception:
                pass
        if include_params:
            params_out: List[Dict[str, Any]] = []
            if core_spec is not None and getattr(core_spec, "params", None):
                params_out = [self._serialize_param(p) for p in core_spec.params]
            elif cmd_spec is not None:
                raw_presets = getattr(cmd_spec, "presets", None) or getattr(cmd_spec, "preset_schema", None)
                if isinstance(raw_presets, (list, tuple)) and raw_presets and hasattr(raw_presets[0], "key"):
                    params_out = [self._serialize_param(p) for p in raw_presets]
                elif raw_presets is not None:
                    entry["presets"] = _json_safe(raw_presets)
                notes = getattr(cmd_spec, "notes", None)
                if notes:
                    entry["notes"] = str(notes)
            if params_out:
                entry["params"] = params_out
        return entry

    # --- Operations ---

    def op_image_list(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        active = self._active_doc()
        images = [self._doc_summary(vid, doc, active) for vid, doc in self._doc_id_map()]
        for snap in self.snapshots.values():
            images.append({
                "id": snap.id,
                "isSnapshot": True,
                "sourceViewId": snap.source_view_id,
                "visible": True,
                "filePath": snap.file_path,
                "geometry": {"width": snap.width, "height": snap.height, "channels": snap.channels},
                "sample": {"bits": 32, "floatingPoint": True, "color": snap.channels >= 3},
                "astrometry": {"hasSolution": snap.has_wcs},
                "views": [{"id": snap.id, "kind": "main"}],
            })
        return {
            "images": images,
            "activeViewId": self._id_for_doc(active) if active is not None else None,
            "sasproTitle": self.saspro_title,
            "mode": self.mode,
        }

    def op_image_describe(self, args: Dict[str, Any]) -> Dict[str, Any]:
        view_id = args.get("viewId")
        include_keywords = bool(args.get("includeKeywords", True))
        chw, hdict, wcs_obj, resolved_id, is_doc = self._resolve_view_pixels(view_id)
        c, h, w = chw.shape
        pix2radec, radec2pix = self._make_wcs_transforms(wcs_obj)
        wcs = metrics.parse_wcs_from_header(
            hdict, w, h, resolved_id,
            pix2radec_fn=pix2radec,
            radec2pix_fn=radec2pix,
        )
        stats: List[Dict[str, Any]] = []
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

        extra: Dict[str, Any] = {}
        if is_doc:
            doc = self._resolve_doc(resolved_id)
            if doc is not None:
                meta = getattr(doc, "metadata", None) or {}
                extra["uid"] = str(doc.uid)
                extra["displayName"] = str(doc.display_name() or resolved_id)
                extra["filePath"] = str(meta.get("file_path")) if meta.get("file_path") else None
                extra["hasMask"] = doc.get_active_mask() is not None if hasattr(doc, "get_active_mask") else False
                extra["canUndo"] = bool(doc.can_undo()) if hasattr(doc, "can_undo") else False
                extra["canRedo"] = bool(doc.can_redo()) if hasattr(doc, "can_redo") else False
                extra["lastUndoName"] = doc.last_undo_name() if hasattr(doc, "last_undo_name") else None
                extra["lastRedoName"] = doc.last_redo_name() if hasattr(doc, "last_redo_name") else None
        elif resolved_id in self.snapshots:
            snap = self.snapshots[resolved_id]
            extra["filePath"] = snap.file_path
            extra["sourceViewId"] = snap.source_view_id
            extra["note"] = snap.note

        return {
            "id": resolved_id,
            "isSnapshot": not is_doc,
            "geometry": {"width": w, "height": h, "channels": c},
            "sample": {"bits": 32, "floatingPoint": True, "color": c >= 3},
            "astrometry": wcs,
            "stats": stats,
            **extra,
            **({"keywords": hdict} if include_keywords else {}),
        }

    def op_image_open(self, args: Dict[str, Any]) -> Dict[str, Any]:
        file_path = str(args.get("filePath") or args.get("path") or "").strip()
        if not file_path:
            raise ValueError("filePath is required")
        abs_path = os.path.abspath(os.path.expanduser(file_path))
        if not os.path.isfile(abs_path):
            raise FileNotFoundError(f"Image file not found: {abs_path}")

        before_uids = {str(d.uid) for d in self._all_image_docs()}
        with _suppress_qt_dialogs() as dialogs:
            primary_doc = self.dm.open_path(abs_path)

        after_pairs = self._doc_id_map()
        active = self._active_doc()
        opened_items = [
            self._doc_summary(vid, d, active)
            for vid, d in after_pairs
            if str(d.uid) not in before_uids
        ]
        if not opened_items and primary_doc is not None:
            opened_items = [self._doc_summary(self._id_for_doc(primary_doc), primary_doc, active)]

        return {
            "opened": True,
            "filePath": abs_path,
            "image": opened_items[0] if opened_items else None,
            "images": opened_items,
            "dialogs": dialogs,
        }

    def op_image_save(self, args: Dict[str, Any]) -> Dict[str, Any]:
        view_id = args.get("viewId")
        doc = self._resolve_doc(view_id)
        if doc is None:
            raise RuntimeError(f"Document not found for save_image: {view_id or 'current'}")
        output_path = str(args.get("filePath") or args.get("path") or "").strip()
        if not output_path:
            raise ValueError("filePath is required")
        abs_path = os.path.abspath(os.path.expanduser(output_path))
        overwrite = bool(args.get("overwrite", True))
        if not overwrite and os.path.exists(abs_path):
            raise FileExistsError(f"Output file already exists (overwrite=false): {abs_path}")
        os.makedirs(os.path.dirname(abs_path) or ".", exist_ok=True)

        bit_depth = args.get("bitDepth")
        if bit_depth in ("32", "32f", 32):
            bit_depth_str = "32-bit floating point"
        elif bit_depth in ("16", 16):
            bit_depth_str = "16-bit"
        elif bit_depth in ("8", 8):
            bit_depth_str = "8-bit"
        elif isinstance(bit_depth, str) and bit_depth.strip():
            bit_depth_str = bit_depth.strip()
        else:
            bit_depth_str = None

        quality = args.get("quality")
        jpeg_quality = max(1, min(100, int(quality))) if quality is not None else None
        max_edge = int(args.get("maxEdge") or 0)

        with _suppress_qt_dialogs() as dialogs:
            if max_edge > 0:
                arr = np.asarray(doc.image, dtype=np.float32)
                h, w = arr.shape[0], arr.shape[1]
                if max(h, w) > max_edge:
                    scale = max_edge / float(max(h, w))
                    nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
                    try:
                        import cv2  # type: ignore
                        resized = cv2.resize(arr, (nw, nh), interpolation=cv2.INTER_AREA)
                    except Exception:
                        yi = np.clip((np.arange(nh, dtype=np.float32) + 0.5) * (h / nh) - 0.5, 0, h - 1).astype(np.int32)
                        xi = np.clip((np.arange(nw, dtype=np.float32) + 0.5) * (w / nw) - 0.5, 0, w - 1).astype(np.int32)
                        resized = arr[yi[:, None], xi[None, :]]
                    tmp_doc = self.ctx.open_new_document(np.ascontiguousarray(resized, dtype=np.float32), metadata={}, name="_bifrost_export_tmp")
                    try:
                        self.dm.save_document(tmp_doc, abs_path, bit_depth_override=bit_depth_str, jpeg_quality=jpeg_quality)
                    finally:
                        self._force_close_doc(tmp_doc)
                else:
                    self.dm.save_document(doc, abs_path, bit_depth_override=bit_depth_str, jpeg_quality=jpeg_quality)
            else:
                self.dm.save_document(
                    doc,
                    abs_path,
                    bit_depth_override=bit_depth_str,
                    jpeg_quality=jpeg_quality,
                )

        return {
            "saved": True,
            "viewId": self._id_for_doc(doc),
            "filePath": abs_path,
            "bytes": os.path.getsize(abs_path) if os.path.isfile(abs_path) else None,
            "bitDepth": bit_depth_str,
            "dialogs": dialogs,
        }

    def op_image_clone(self, args: Dict[str, Any]) -> Dict[str, Any]:
        source_id = args.get("viewId")
        src_doc = self._resolve_doc(source_id)
        if src_doc is None:
            raise RuntimeError(f"Source document not found: {source_id or 'current'}")
        new_name = str(args.get("newId") or f"{src_doc.display_name()}_clone").strip()
        overwrite = bool(args.get("overwrite", False))

        if overwrite:
            existing = self._resolve_doc(new_name)
            if existing is not None and existing is not src_doc:
                self._force_close_doc(existing)

        with _suppress_qt_dialogs() as dialogs:
            cloned = self.dm.duplicate_document(src_doc, new_name=new_name)

        active = self._active_doc()
        vid = self._id_for_doc(cloned)
        summary = self._doc_summary(vid, cloned, active)
        return {
            "sourceViewId": self._id_for_doc(src_doc),
            "newId": vid,
            "uid": str(cloned.uid),
            "width": summary["geometry"]["width"],
            "height": summary["geometry"]["height"],
            "image": summary,
            "dialogs": dialogs,
        }

    def _force_close_doc(self, doc: Any) -> bool:
        prev_force = getattr(self.app, "_force_close_all", False)
        try:
            setattr(self.app, "_force_close_all", True)
            with _suppress_qt_dialogs():
                return bool(self.ctx.close_document(doc, force=True))
        finally:
            setattr(self.app, "_force_close_all", prev_force)

    def op_image_manage(self, args: Dict[str, Any]) -> Dict[str, Any]:
        close_ids = list(args.get("closeIds") or [])
        close_all_except = args.get("closeAllExcept")
        close_matching = list(args.get("closeMatching") or [])
        keep_ids = set(str(x) for x in (args.get("keepIds") or []))
        activate_id = args.get("activateId")
        rename_spec = args.get("rename")
        stf_ids = list(args.get("stfIds") or [])
        stf_mode = str(args.get("stfMode") or "auto")
        target_bg = args.get("targetBackground")
        sigma = args.get("shadowsClipping")

        closed: List[str] = []
        missing: List[str] = []
        stf_updated: List[str] = []
        renamed: Optional[Dict[str, str]] = None
        activated: Optional[str] = None

        if close_all_except is not None:
            keep_set = set(str(x) for x in close_all_except) | keep_ids
            for vid, doc in list(self._doc_id_map()):
                if vid in keep_set or str(doc.uid) in keep_set or str(doc.display_name() or "") in keep_set:
                    continue
                if self._force_close_doc(doc):
                    closed.append(vid)

        if close_matching:
            for vid, doc in list(self._doc_id_map()):
                name = str(doc.display_name() or "")
                if vid in keep_ids or str(doc.uid) in keep_ids or name in keep_ids:
                    continue
                if any(fnmatch.fnmatchcase(vid, pat) or fnmatch.fnmatchcase(name, pat) for pat in close_matching):
                    if self._force_close_doc(doc):
                        closed.append(vid)

        for cid in close_ids:
            doc = self._resolve_doc(str(cid))
            if doc is None:
                missing.append(str(cid))
                continue
            vid = self._id_for_doc(doc)
            if self._force_close_doc(doc):
                closed.append(vid)

        if isinstance(rename_spec, dict) and rename_spec.get("viewId") and rename_spec.get("newName"):
            doc = self._resolve_doc(str(rename_spec["viewId"]))
            if doc is None:
                missing.append(str(rename_spec["viewId"]))
            else:
                old_vid = self._id_for_doc(doc)
                new_name = str(rename_spec["newName"]).strip()
                self.ctx.rename_document(str(doc.uid), new_name)
                renamed = {"from": old_vid, "to": self._id_for_doc(doc)}

        if activate_id:
            doc = self._resolve_doc(str(activate_id))
            if doc is None:
                missing.append(str(activate_id))
            else:
                self.dm.set_active_document(doc)
                try:
                    self.ctx.activate_view(str(doc.uid))
                except Exception:
                    pass
                activated = self._id_for_doc(doc)

        for sid in stf_ids:
            doc = self._resolve_doc(str(sid))
            if doc is None:
                missing.append(str(sid))
                continue
            sub = self.ctx._find_subwindow_for_doc(doc) if hasattr(self.ctx, "_find_subwindow_for_doc") else None
            if sub is not None:
                if stf_mode == "reset" or stf_mode == "asis":
                    if hasattr(sub, "set_autostretch"):
                        sub.set_autostretch(False)
                else:
                    if hasattr(sub, "set_autostretch_linked"):
                        sub.set_autostretch_linked(stf_mode != "auto_unlinked")
                    if target_bg is not None and hasattr(sub, "set_autostretch_target"):
                        sub.set_autostretch_target(float(target_bg))
                    if sigma is not None and hasattr(sub, "set_autostretch_sigma"):
                        sub.set_autostretch_sigma(abs(float(sigma)))
                    if hasattr(sub, "set_autostretch"):
                        sub.set_autostretch(True)
                stf_updated.append(self._id_for_doc(doc))

        return {
            "closed": closed,
            "activated": activated,
            "renamed": renamed,
            "stfUpdated": stf_updated,
            "missing": missing,
            "remainingCount": len(self._all_image_docs()),
        }

    def op_mask_set(self, args: Dict[str, Any]) -> Dict[str, Any]:
        view_id = args.get("viewId")
        doc = self._resolve_doc(view_id)
        if doc is None:
            raise RuntimeError(f"Target document not found for set_mask: {view_id or 'current'}")
        vid = self._id_for_doc(doc)
        remove = bool(args.get("remove", False))
        inverted = bool(args.get("inverted", False))
        mask_view_id = args.get("maskViewId")

        if remove:
            active_mid = getattr(doc, "active_mask_id", None)
            if active_mid and hasattr(doc, "remove_mask"):
                doc.remove_mask(active_mid)
            elif hasattr(doc, "clear_active_mask"):
                doc.clear_active_mask()
            return {"viewId": vid, "hasMask": doc.get_active_mask() is not None, "maskId": None, "inverted": False}

        if not mask_view_id:
            if inverted:
                existing = doc.get_active_mask()
                if existing is not None:
                    inv = np.clip(1.0 - np.asarray(existing, dtype=np.float32), 0.0, 1.0)
                    mid = doc.add_mask(inv, make_active=True)
                    return {"viewId": vid, "hasMask": True, "maskId": str(mid), "inverted": True}
            return {
                "viewId": vid,
                "hasMask": doc.get_active_mask() is not None,
                "maskId": str(getattr(doc, "active_mask_id", None)) if doc.get_active_mask() is not None else None,
                "inverted": inverted,
            }

        mask_chw, _hdict, _wcs, mask_resolved, _ = self._resolve_view_pixels(str(mask_view_id))
        if mask_chw.shape[0] >= 3:
            mask_2d = (0.2126 * mask_chw[0] + 0.7152 * mask_chw[1] + 0.0722 * mask_chw[2]).astype(np.float32)
        else:
            mask_2d = mask_chw[0].astype(np.float32)
        mask_2d = np.clip(mask_2d, 0.0, 1.0)
        if inverted:
            mask_2d = 1.0 - mask_2d

        target_h, target_w = doc.image.shape[0], doc.image.shape[1]
        if mask_2d.shape != (target_h, target_w):
            raise ValueError(
                f"Mask shape {mask_2d.shape} does not match target document '{vid}' shape {(target_h, target_w)}"
            )
        mid = doc.add_mask(mask_2d, mask_id=mask_resolved, make_active=True)
        return {
            "viewId": vid,
            "hasMask": True,
            "maskId": str(mid),
            "maskSource": mask_resolved,
            "inverted": inverted,
        }

    # --- 32-bit Lossless Virtual Snapshots ---

    def op_snapshot_list(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "snapshots": [
                {
                    "id": s.id,
                    "label": s.label,
                    "sourceViewId": s.source_view_id,
                    "filePath": s.file_path,
                    "width": s.width,
                    "height": s.height,
                    "channels": s.channels,
                    "hasWcs": s.has_wcs,
                    "createdAt": s.created_at,
                    "note": s.note,
                }
                for s in self.snapshots.values()
            ]
        }

    def op_snapshot_create(self, args: Dict[str, Any]) -> Dict[str, Any]:
        view_id = args.get("viewId")
        doc = self._resolve_doc(view_id)
        if doc is None:
            raise RuntimeError(f"No SASpro document found to snapshot ({view_id or 'current'}).")
        src_vid = self._id_for_doc(doc)
        raw_name = str(args.get("name") or f"snap_{len(self.snapshots) + 1:02d}").strip()
        snap_id = _safe_id(raw_name)
        note = str(args["note"]).strip() if args.get("note") else None

        arr = np.ascontiguousarray(np.asarray(doc.image, dtype=np.float32))
        chw = metrics.normalize_hwc_pixels(arr, top_down=True)
        c, h, w = chw.shape
        hdict, wcs_obj = self._doc_header_and_wcs(doc)
        wcs_str = None
        if wcs_obj is not None:
            try:
                wcs_str = wcs_obj.to_header().tostring(sep="\n")
            except Exception:
                wcs_str = None

        npy_path = os.path.join(self.snapshot_dir, f"{snap_id}.npy")
        meta_path = os.path.join(self.snapshot_dir, f"{snap_id}.json")
        np.save(npy_path, arr)
        meta_blob = {
            "id": snap_id,
            "label": raw_name,
            "sourceViewId": src_vid,
            "width": w,
            "height": h,
            "channels": c,
            "hasWcs": bool(wcs_obj is not None and getattr(wcs_obj, "has_celestial", False)),
            "createdAt": time.time(),
            "headerDict": hdict,
            "wcsHeaderStr": wcs_str,
            "note": note,
        }
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(meta_blob, f)

        entry = SnapshotEntry(
            id=snap_id,
            label=raw_name,
            source_view_id=src_vid,
            file_path=npy_path,
            meta_path=meta_path,
            width=w,
            height=h,
            channels=c,
            has_wcs=meta_blob["hasWcs"],
            created_at=meta_blob["createdAt"],
            header_dict=hdict,
            wcs_header_str=wcs_str,
            note=note,
        )
        self.snapshots[snap_id] = entry
        self._cache_put(snap_id, chw)
        return {
            "created": True,
            "snapshot": {
                "id": entry.id,
                "label": entry.label,
                "sourceViewId": entry.source_view_id,
                "width": w,
                "height": h,
                "channels": c,
                "hasWcs": entry.has_wcs,
                "note": entry.note,
            },
        }

    def op_snapshot_restore(self, args: Dict[str, Any]) -> Dict[str, Any]:
        snap_id = str(args.get("name") or "").strip()
        if not snap_id or snap_id not in self.snapshots:
            raise KeyError(f"Snapshot '{snap_id}' not found. Available: {list(self.snapshots.keys())}")
        snap = self.snapshots[snap_id]
        arr = np.load(snap.file_path, allow_pickle=False).astype(np.float32, copy=False)
        open_as_new = bool(args.get("openAsNew", False))
        target_vid = args.get("viewId") or snap.source_view_id
        doc = None if open_as_new else self._resolve_doc(target_vid)

        if doc is not None:
            doc.apply_edit(arr, step_name=f"Restore snapshot {snap.id}")
            return {"restored": True, "snapshotId": snap.id, "viewId": self._id_for_doc(doc), "mode": "in_place"}

        meta: Dict[str, Any] = {}
        if snap.wcs_header_str:
            try:
                from astropy.io import fits  # type: ignore
                from astropy.wcs import WCS  # type: ignore
                hdr = fits.Header.fromstring(snap.wcs_header_str, sep="\n")
                meta["wcs_header"] = hdr
                meta["wcs"] = WCS(hdr, naxis=2)
            except Exception:
                pass
        new_doc = self.ctx.open_new_document(arr, metadata=meta, name=snap.id)
        return {"restored": True, "snapshotId": snap.id, "viewId": self._id_for_doc(new_doc), "mode": "new_document"}

    def op_snapshot_delete(self, args: Dict[str, Any]) -> Dict[str, Any]:
        snap_id = str(args.get("name") or "").strip()
        snap = self.snapshots.pop(snap_id, None)
        if snap is None:
            raise KeyError(f"Snapshot '{snap_id}' not found.")
        self._pixel_cache.pop(snap_id, None)
        for p in (snap.file_path, snap.meta_path):
            try:
                if os.path.exists(p):
                    os.unlink(p)
            except OSError:
                pass
        return {"deleted": True, "snapshotId": snap_id, "remaining": list(self.snapshots.keys())}

    # --- History / Undo / Redo ---

    def _undo_stack_names(self, doc: Any) -> List[str]:
        names: List[str] = []
        try:
            raw = doc.get_undo_stack() if hasattr(doc, "get_undo_stack") else []
            for item in raw or []:
                if isinstance(item, str):
                    names.append(item)
                elif isinstance(item, (tuple, list)) and len(item) >= 1:
                    # SASpro undo stack entries are often (img, meta, step_name) or (step_name, ...)
                    str_parts = [x for x in item if isinstance(x, str)]
                    names.append(str_parts[-1] if str_parts else "edit")
                elif isinstance(item, dict):
                    names.append(str(item.get("name") or item.get("step_name") or "edit"))
                else:
                    names.append(str(getattr(item, "name", None) or getattr(item, "step_name", None) or "edit"))
        except Exception:
            pass
        return names

    def op_history_get(self, args: Dict[str, Any]) -> Dict[str, Any]:
        view_id = args.get("viewId")
        doc = self._resolve_doc(view_id)
        if doc is None:
            raise RuntimeError(f"Document not found for history.get: {view_id or 'current'}")
        stack = self._undo_stack_names(doc)
        redo_stack = getattr(doc, "_redo_stack", None) or []
        redo_len = len(redo_stack) if hasattr(redo_stack, "__len__") else (1 if doc.can_redo() else 0)
        entries = [{"index": 0, "name": "Initial", "isCurrent": len(stack) == 0}]
        for idx, name in enumerate(stack, start=1):
            entries.append({"index": idx, "name": name, "isCurrent": idx == len(stack)})
        return {
            "viewId": self._id_for_doc(doc),
            "uid": str(doc.uid),
            "position": len(stack),
            "undoDepth": len(stack),
            "redoDepth": redo_len,
            "canUndo": bool(doc.can_undo()),
            "canRedo": bool(doc.can_redo()),
            "lastUndoName": doc.last_undo_name() if hasattr(doc, "last_undo_name") else None,
            "lastRedoName": doc.last_redo_name() if hasattr(doc, "last_redo_name") else None,
            "entries": entries,
        }

    def op_history_seek(self, args: Dict[str, Any]) -> Dict[str, Any]:
        view_id = args.get("viewId")
        doc = self._resolve_doc(view_id)
        if doc is None:
            raise RuntimeError(f"Document not found for history.seek: {view_id or 'current'}")

        cur_depth = len(self._undo_stack_names(doc))
        if "delta" in args and args["delta"] is not None:
            delta = int(args["delta"])
        elif "position" in args and args["position"] is not None:
            delta = int(args["position"]) - cur_depth
        else:
            raise ValueError("Either 'delta' or 'position' is required for history.seek")

        steps_applied = 0
        if delta < 0:
            for _ in range(abs(delta)):
                if not doc.can_undo():
                    break
                doc.undo()
                steps_applied -= 1
        elif delta > 0:
            for _ in range(delta):
                if not doc.can_redo():
                    break
                doc.redo()
                steps_applied += 1

        new_depth = len(self._undo_stack_names(doc))
        return {
            "viewId": self._id_for_doc(doc),
            "previousPosition": cur_depth,
            "position": new_depth,
            "stepsApplied": steps_applied,
            "canUndo": bool(doc.can_undo()),
            "canRedo": bool(doc.can_redo()),
            "lastUndoName": doc.last_undo_name() if hasattr(doc, "last_undo_name") else None,
            "lastRedoName": doc.last_redo_name() if hasattr(doc, "last_redo_name") else None,
        }

    # --- Dynamic SASpro Tool Discovery & Execution ---

    def op_tools_list(self, args: Dict[str, Any]) -> Dict[str, Any]:
        cmd_reg, core_reg = self._load_tool_catalog()
        tool_id = str(args.get("toolId") or "").strip()
        query = str(args.get("query") or "").strip().lower()
        group_filter = str(args.get("group") or "").strip().lower()
        include_params = bool(args.get("includeParams", False))

        all_ids = sorted(set(cmd_reg.keys()) | set(core_reg.keys()))

        if tool_id:
            # Resolve exact or alias match
            resolved_id = tool_id if (tool_id in cmd_reg or tool_id in core_reg) else None
            if resolved_id is None:
                for tid in all_ids:
                    cs = core_reg.get(tid)
                    cm = cmd_reg.get(tid)
                    aliases = list(getattr(cs, "aliases", None) or []) + list(getattr(cm, "aliases", None) or [])
                    if tool_id in aliases or tid.lower() == tool_id.lower():
                        resolved_id = tid
                        break
            if resolved_id is None:
                suggestions = difflib.get_close_matches(tool_id, all_ids, n=6, cutoff=0.35)
                raise KeyError(f"Unknown SASpro tool '{tool_id}'. Closest matches: {suggestions}")
            return {
                "tool": self._serialize_tool_entry(resolved_id, cmd_reg.get(resolved_id), core_reg.get(resolved_id), include_params=True),
                "totalTools": len(all_ids),
            }

        items: List[Dict[str, Any]] = []
        for tid in all_ids:
            entry = self._serialize_tool_entry(tid, cmd_reg.get(tid), core_reg.get(tid), include_params=include_params)
            if group_filter and entry["group"].lower() != group_filter:
                continue
            if query:
                hay = f"{entry['id']} {entry['name']} {entry['summary']} {' '.join(entry['aliases'])}".lower()
                if query not in hay:
                    continue
            items.append(entry)

        return {
            "count": len(items),
            "totalTools": len(all_ids),
            "tools": items,
        }

    def _run_single_tool(self, tool_id: str, preset: Dict[str, Any], view_id: Optional[str], on_base: bool, open_ui: bool) -> Dict[str, Any]:
        from setiastro.saspro.ops import command_runner, apply_result  # type: ignore

        cmd_reg, core_reg = self._load_tool_catalog()
        # Resolve alias if needed
        resolved_id = tool_id
        if resolved_id not in cmd_reg and resolved_id not in core_reg:
            all_ids = sorted(set(cmd_reg.keys()) | set(core_reg.keys()))
            for tid in all_ids:
                aliases = list(getattr(core_reg.get(tid), "aliases", None) or []) + list(getattr(cmd_reg.get(tid), "aliases", None) or [])
                if tool_id in aliases or tid.lower() == tool_id.lower():
                    resolved_id = tid
                    break
            else:
                suggestions = difflib.get_close_matches(tool_id, all_ids, n=6, cutoff=0.35)
                raise KeyError(f"Unknown SASpro tool '{tool_id}'. Closest matches: {suggestions}")

        doc = self._resolve_doc(view_id)
        if doc is None:
            raise RuntimeError(
                f"No target SASpro document found for '{resolved_id}' (viewId={view_id or 'current'}). "
                "Open an image first with open_image."
            )

        before_uids = {str(d.uid) for d in self._all_image_docs()}
        before_undo = len(self._undo_stack_names(doc))
        started = time.monotonic()

        with _suppress_qt_dialogs() as dialogs:
            if resolved_id in cmd_reg:
                runner_used = "command_runner"
                command_runner.run_command(
                    self.ctx,
                    resolved_id,
                    dict(preset or {}),
                    target_doc=doc,
                    on_base=on_base,
                    open_ui=open_ui,
                )
            else:
                runner_used = "tool_core"
                spec = core_reg[resolved_id]
                arr = np.asarray(doc.image)
                is_mono = arr.ndim == 2 or (arr.ndim == 3 and arr.shape[2] == 1)
                tc = apply_result.context_from_legacy(self.ctx, is_mono=is_mono)
                apply_result.run_core_on_document(spec, doc, dict(preset or {}), tc, main=self.app)

        elapsed_ms = round((time.monotonic() - started) * 1000.0, 1)
        active = self._active_doc()
        created_views = [
            self._doc_summary(vid, d, active)
            for vid, d in self._doc_id_map()
            if str(d.uid) not in before_uids
        ]
        after_undo = len(self._undo_stack_names(doc))
        return {
            "ok": True,
            "toolId": resolved_id,
            "runner": runner_used,
            "viewId": self._id_for_doc(doc),
            "preset": _json_safe(preset or {}),
            "undoDepthBefore": before_undo,
            "undoDepthAfter": after_undo,
            "lastUndoName": doc.last_undo_name() if hasattr(doc, "last_undo_name") else None,
            "createdViews": created_views,
            "dialogs": dialogs,
            "elapsedMs": elapsed_ms,
        }

    def op_tool_run(self, args: Dict[str, Any]) -> Dict[str, Any]:
        tool_id = str(args.get("toolId") or "").strip()
        if not tool_id:
            raise ValueError("toolId is required")
        preset = args.get("preset") if isinstance(args.get("preset"), dict) else {}
        view_id = args.get("viewId")
        on_base = bool(args.get("onBase", True))
        open_ui = bool(args.get("openUi", False))
        return self._run_single_tool(tool_id, preset, view_id, on_base, open_ui)

    def op_pipeline(self, args: Dict[str, Any]) -> Dict[str, Any]:
        steps = args.get("steps")
        if not isinstance(steps, list) or not steps:
            raise ValueError("steps must be a non-empty list")
        default_view_id = args.get("viewId")
        snap_before = args.get("snapshotBefore")
        snap_after = args.get("snapshotAfter")

        before_info = None
        if snap_before:
            before_info = self.op_snapshot_create({
                "name": str(snap_before),
                "viewId": default_view_id,
                "note": "Pipeline pre-step snapshot",
            })

        results: List[Dict[str, Any]] = []
        for idx, step in enumerate(steps):
            if isinstance(step, str):
                step_tool = step.strip()
                step_preset: Dict[str, Any] = {}
                step_view = default_view_id
                step_on_base = True
            elif isinstance(step, dict):
                step_tool = str(step.get("toolId") or "").strip()
                step_preset = step.get("preset") if isinstance(step.get("preset"), dict) else {}
                step_view = step.get("viewId") or default_view_id
                step_on_base = bool(step.get("onBase", True))
            else:
                raise ValueError(f"Invalid step at index {idx}")
            res = self._run_single_tool(step_tool, step_preset, step_view, step_on_base, False)
            results.append({"stepIndex": idx, **res})

        after_info = None
        if snap_after:
            after_info = self.op_snapshot_create({
                "name": str(snap_after),
                "viewId": default_view_id,
                "note": "Pipeline post-step snapshot",
            })

        return {
            "ok": True,
            "stepsExecuted": len(results),
            "results": results,
            "snapshotBefore": before_info["snapshot"] if before_info else None,
            "snapshotAfter": after_info["snapshot"] if after_info else None,
        }

    def op_python(self, args: Dict[str, Any]) -> Dict[str, Any]:
        code = str(args.get("code") or "")
        if not code.strip():
            raise ValueError("code is required")
        view_id = args.get("viewId")
        doc = self._resolve_doc(view_id) if view_id else self._active_doc()
        img_copy = np.asarray(doc.image, dtype=np.float32).copy() if doc is not None else None

        def _set_image(new_img: np.ndarray, step_name: str = "Bifrost Python", target_view: Optional[str] = None) -> str:
            t_doc = self._resolve_doc(target_view) if target_view else doc
            if t_doc is None:
                raise RuntimeError("No target document available for set_image()")
            arr = np.ascontiguousarray(np.asarray(new_img, dtype=np.float32))
            t_doc.apply_edit(arr, step_name=step_name)
            return self._id_for_doc(t_doc)

        def _open_new(new_img: np.ndarray, name: str = "Python_Output", metadata: Optional[Dict[str, Any]] = None) -> str:
            arr = np.ascontiguousarray(np.asarray(new_img, dtype=np.float32))
            nd = self.ctx.open_new_document(arr, metadata=metadata or {}, name=name)
            return self._id_for_doc(nd)

        ns: Dict[str, Any] = {
            "__builtins__": __builtins__,
            "ctx": self.ctx,
            "dm": self.dm,
            "doc": doc,
            "img": img_copy,
            "np": np,
            "set_image": _set_image,
            "open_new_document": _open_new,
            "result": None,
        }
        stdout_buf = io.StringIO()
        stderr_buf = io.StringIO()
        started = time.monotonic()
        with _suppress_qt_dialogs() as dialogs, contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            exec(compile(code, "<bifrost_saspro_python>", "exec"), ns, ns)

        elapsed_ms = round((time.monotonic() - started) * 1000.0, 1)
        return {
            "ok": True,
            "viewId": self._id_for_doc(doc) if doc is not None else None,
            "result": _json_safe(ns.get("result")),
            "stdout": stdout_buf.getvalue(),
            "stderr": stderr_buf.getvalue(),
            "dialogs": dialogs,
            "elapsedMs": elapsed_ms,
        }

    # --- 32-bit Scientific Metrics & Rendering ---

    def op_native_render(self, args: Dict[str, Any]) -> Dict[str, Any]:
        output_path = str(args.get("outputPath") or "").strip()
        if not output_path:
            raise ValueError("outputPath is required")
        os.makedirs(os.path.dirname(os.path.abspath(output_path)) or ".", exist_ok=True)
        stf = str(args.get("stf") or "auto")
        rect = args.get("rect")
        quality = int(args.get("quality") or 90)

        view_ids = args.get("viewIds")
        if isinstance(view_ids, list) and len(view_ids) >= 2:
            labels = list(args.get("labels") or [])
            views: List[Tuple[str, str, np.ndarray]] = []
            stf_overrides: List[Optional[str]] = []
            for idx, vid in enumerate(view_ids[:4]):
                svid = str(vid)
                expanded = os.path.abspath(os.path.expanduser(svid))
                is_disk_ref = (
                    svid not in self.snapshots
                    and self._resolve_doc(svid) is None
                    and os.path.isfile(expanded)
                )
                if is_disk_ref:
                    chw = metrics.load_reference_chw(expanded)
                    resolved_id = os.path.basename(expanded)
                    stf_overrides.append("asis")
                else:
                    chw, _hdict, _wcs, resolved_id, _ = self._resolve_view_pixels(svid)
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
        max_edge = int(args.get("maxEdge") or 1600)
        chw, _hdict, _wcs, resolved_id, _ = self._resolve_view_pixels(view_id)
        _, src_h, src_w = chw.shape
        rgb8, crop_rect, effective_mode = metrics.apply_stf_to_uint8(chw, stf=stf, rect=rect, max_edge=max_edge)
        mime = metrics.write_encoded_image(rgb8, output_path, quality=quality)
        return {
            "viewId": resolved_id,
            "width": int(rgb8.shape[1]),
            "height": int(rgb8.shape[0]),
            "sourceWidth": int(src_w),
            "sourceHeight": int(src_h),
            "cropRect": list(crop_rect),
            "stfMode": effective_mode,
            "mimeType": mime,
            "outputPath": output_path,
            "warnings": [],
        }

    def op_native_histogram(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _hdict, _wcs, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_histogram(
            chw,
            resolved_id,
            rect=args.get("rect"),
            include_luminance=bool(args.get("includeLuminance", True)),
        )

    def op_native_noise(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _hdict, _wcs, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_noise(chw, resolved_id)

    def op_native_noise_spectrum(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _hdict, _wcs, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        baseline_id = args.get("baselineViewId")
        baseline_chw = None
        resolved_base_id = None
        if baseline_id:
            baseline_chw, _bh, _bw, resolved_base_id, _ = self._resolve_view_pixels(str(baseline_id))
        return metrics.compute_noise_spectrum(
            chw,
            resolved_id,
            rect=args.get("rect"),
            baseline_chw=baseline_chw,
            baseline_view_id=resolved_base_id,
        )

    def op_native_color_spectrum(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _hdict, _wcs, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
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
        cand_chw, _ch, _cw, resolved_cand, _ = self._resolve_view_pixels(args.get("viewId"))
        base_chw, _bh, _bw, resolved_base, _ = self._resolve_view_pixels(str(baseline_id))
        truth_id = args.get("truthViewId")
        truth_chw = None
        resolved_truth = None
        if truth_id:
            truth_chw, _th, _tw, resolved_truth, _ = self._resolve_view_pixels(str(truth_id))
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
        target_chw, _th, _tw, resolved_target, _ = self._resolve_view_pixels(args.get("viewId"))
        ref_chw, _rh, _rw, resolved_ref, _ = self._resolve_view_pixels(str(ref_id))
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
        chw, _hdict, _wcs, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_artifact_scan(
            chw,
            resolved_id,
            max_trails=int(args.get("maxTrails", 8)),
            trail_snr_threshold=float(args.get("trailSnrThreshold", 6.0)),
            max_halo_stars=int(args.get("maxHaloStars", 8)),
            max_halo_radius_px=int(args.get("maxHaloRadiusPx", 120)),
        )

    def op_native_gradient(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _hdict, _wcs, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_gradient(
            chw,
            resolved_id,
            grid_size=int(args.get("gridSize", 5)),
            box_fraction=float(args.get("boxFraction", 0.04)),
        )

    def op_native_neutrality(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, _hdict, _wcs, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        return metrics.compute_neutrality(
            chw,
            resolved_id,
            mode=str(args.get("mode", "linear")),
            signal_channel=str(args.get("signalChannel", "R")),
            target_samples=int(args.get("targetSamples", 150_000)),
        )

    def op_native_psf(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, hdict, wcs_obj, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        _, h, w = chw.shape
        pix2radec, _ = self._make_wcs_transforms(wcs_obj)
        wcs_info = metrics.parse_wcs_from_header(hdict, w, h, resolved_id, pix2radec_fn=pix2radec)
        res_arcsec = wcs_info.get("resolutionArcsecPerPx")
        return metrics.compute_psf(
            chw,
            resolved_id,
            siril_stars=None,
            resolution_arcsec=res_arcsec,
            psf_type=str(args.get("psfType", "moffat")),
            max_stars=int(args.get("maxStars", 500)),
            radial_profiles=int(args.get("radialProfiles", 5)),
        )

    def op_native_wcs(self, args: Dict[str, Any]) -> Dict[str, Any]:
        chw, hdict, wcs_obj, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        _, h, w = chw.shape
        pix2radec, radec2pix = self._make_wcs_transforms(wcs_obj)
        return metrics.parse_wcs_from_header(
            hdict,
            w,
            h,
            resolved_id,
            pix2radec_fn=pix2radec,
            radec2pix_fn=radec2pix,
            pixel_points=args.get("pixelPoints"),
            celestial_points=args.get("celestialPoints"),
        )

    def op_native_catalog_objects(self, args: Dict[str, Any]) -> Dict[str, Any]:
        if bool(args.get("listCatalogs", False)):
            return metrics.query_field_objects_csv(None, "", 0, 0, list_catalogs=True)
        chw, _hdict, wcs_obj, resolved_id, _ = self._resolve_view_pixels(args.get("viewId"))
        _, h, w = chw.shape
        pix2radec, radec2pix = self._make_wcs_transforms(wcs_obj)
        return metrics.query_field_objects_csv(
            chw,
            resolved_id,
            w,
            h,
            pix2radec_fn=pix2radec,
            radec2pix_fn=radec2pix,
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
        return {"shuttingDown": True}

    def dispatch(self, operation: str, args: Dict[str, Any]) -> Dict[str, Any]:
        table = {
            "image.list": self.op_image_list,
            "image.describe": self.op_image_describe,
            "image.open": self.op_image_open,
            "image.save": self.op_image_save,
            "image.clone": self.op_image_clone,
            "image.manage": self.op_image_manage,
            "mask.set": self.op_mask_set,
            "snapshot.list": self.op_snapshot_list,
            "snapshot.create": self.op_snapshot_create,
            "snapshot.restore": self.op_snapshot_restore,
            "snapshot.delete": self.op_snapshot_delete,
            "history.get": self.op_history_get,
            "history.seek": self.op_history_seek,
            "saspro.tools.list": self.op_tools_list,
            "saspro.tool.run": self.op_tool_run,
            "saspro.pipeline": self.op_pipeline,
            "saspro.python": self.op_python,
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


class BifrostSasproServer:
    """Non-blocking bifrost/2 IPC server integrated with SASpro's PyQt6 event loop."""

    def __init__(self, core: SasproBridgeCore) -> None:
        self.core = core
        self._sock: Optional[socket.socket] = None
        self._accept_thread: Optional[threading.Thread] = None
        self._timer: Any = None
        self._work_q: "queue.Queue[Tuple[str, str, Dict[str, Any], Any, threading.Lock]]" = queue.Queue()
        self._cleaned = False
        self._clean_lock = threading.Lock()
        self._win_pending_handle: Optional[int] = None
        self._win_connect_event: Any = None

    def is_alive(self) -> bool:
        return not self.core.shutdown_event.is_set() and not self._cleaned

    def _send_json(self, conn: Any, lock: threading.Lock, obj: Dict[str, Any]) -> None:
        payload = (json.dumps(obj, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")
        with lock:
            conn.sendall(payload)

    def _write_descriptor(self) -> None:
        os.makedirs(os.path.dirname(self.core.descriptor_path), exist_ok=True)
        tmp = self.core.descriptor_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.core.runtime_info(), f, indent=2)
        os.replace(tmp, self.core.descriptor_path)

    def _drain_one_on_gui_thread(self) -> None:
        if self.core.shutdown_event.is_set():
            self.cleanup()
            return
        try:
            req_id, op, args, conn, send_lock = self._work_q.get_nowait()
        except queue.Empty:
            return

        with self.core._jobs_lock:
            job = self.core._jobs.get(req_id)
            if job and job.get("state") == "cancelled":
                return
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
                    "error": {"code": "UNKNOWN_OPERATION", "message": f"Unsupported SASpro operation: {op}"},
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
                    "data": _json_safe(data),
                }
        except Exception as exc:
            code = "SASPRO_OPERATION_FAILED"
            if isinstance(exc, FileNotFoundError):
                code = "FILE_NOT_FOUND"
            elif isinstance(exc, FileExistsError):
                code = "FILE_EXISTS"
            elif isinstance(exc, ValueError):
                code = "INVALID_ARGUMENTS"
            elif isinstance(exc, KeyError):
                code = "NOT_FOUND"
            resp = {
                "type": "response",
                "protocol": BIFROST_PROTOCOL,
                "id": req_id,
                "outcome": "failed",
                "execution": "finished" if started else "not_started",
                "error": {
                    "code": code,
                    "message": str(exc),
                    "details": traceback.format_exc(limit=6),
                },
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

        if self.core.shutdown_event.is_set():
            self.cleanup()

    def _handle_client(self, conn: Any) -> None:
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
            except Exception:
                pass

    def _handle_message(self, msg: Dict[str, Any], conn: Any, send_lock: threading.Lock) -> None:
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

    def _accept_loop_unix(self) -> None:
        assert self._sock is not None
        while not self.core.shutdown_event.is_set():
            try:
                conn, _ = self._sock.accept()
                t = threading.Thread(target=self._handle_client, args=(conn,), daemon=True)
                t.start()
            except socket.timeout:
                continue
            except OSError:
                break

    def _accept_loop_win(self) -> None:
        pending_handle = self._win_pending_handle
        connect_event = self._win_connect_event
        self._win_pending_handle = None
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
                            wait_res = _kernel32.WaitForSingleObject(connect_event, 250)
                            if wait_res == _WAIT_OBJECT_0:
                                dummy = wintypes.DWORD(0)
                                if _kernel32.GetOverlappedResult(pending_handle, ctypes.byref(ov), ctypes.byref(dummy), False):
                                    connected = True
                                break
                            if wait_res == _WAIT_TIMEOUT:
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

    def start(self) -> None:
        """Bind socket/pipe synchronously, attach Qt main-thread QTimer, and return immediately."""
        if os.name == "nt":
            os.makedirs(os.path.dirname(self.core.descriptor_path), exist_ok=True)
            self._win_pending_handle = _win_create_pipe_instance(self.core.endpoint)
            self._win_connect_event = _kernel32.CreateEventW(None, True, False, None)
            self._write_descriptor()
            self._accept_thread = threading.Thread(target=self._accept_loop_win, daemon=True)
            self._accept_thread.start()
        else:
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
            self._sock.settimeout(0.3)
            self._write_descriptor()
            self._accept_thread = threading.Thread(target=self._accept_loop_unix, daemon=True)
            self._accept_thread.start()

        if QTimer is None:
            raise RuntimeError("PyQt6 QTimer is required to host Bifrost inside Seti Astro Suite Pro.")

        self._timer = QTimer(self.core.app)
        self._timer.setInterval(5)
        self._timer.timeout.connect(self._drain_one_on_gui_thread)
        self._timer.start()

        try:
            from PyQt6.QtWidgets import QApplication  # type: ignore
            qapp = QApplication.instance()
            if qapp is not None:
                qapp.aboutToQuit.connect(self.cleanup)
        except Exception:
            pass
        atexit.register(self.cleanup)

        self.core._log(
            f"BIFROST_SASPRO_READY instance={self.core.instance_id} endpoint={self.core.endpoint}"
        )

    def cleanup(self) -> None:
        with self._clean_lock:
            if self._cleaned:
                return
            self._cleaned = True
        self.core.stopping = True
        self.core.shutdown_event.set()
        if self._timer is not None:
            try:
                self._timer.stop()
            except Exception:
                pass
            self._timer = None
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
        try:
            bridges = getattr(self.core.app, "_bifrost_saspro_bridges", None)
            if isinstance(bridges, dict):
                for k, v in list(bridges.items()):
                    if v is self:
                        bridges.pop(k, None)
            if getattr(self.core.app, "_bifrost_saspro_bridge", None) is self:
                setattr(self.core.app, "_bifrost_saspro_bridge", None)
        except Exception:
            pass


def run(ctx: Any, home_dir: Optional[str] = None, slot: Optional[int] = None) -> Dict[str, Any]:
    """SASpro script entrypoint (`--run-script` or Scripts menu). Idempotent & non-blocking."""
    resolved_home = os.path.abspath(os.path.expanduser(home_dir)) if home_dir else resolve_saspro_home()
    bridges = getattr(ctx.app, "_bifrost_saspro_bridges", None)
    if not isinstance(bridges, dict):
        bridges = {}
        setattr(ctx.app, "_bifrost_saspro_bridges", bridges)

    existing = bridges.get(resolved_home)
    if existing is not None and existing.is_alive():
        if getattr(existing.core, "build_id", None) == BIFROST_BUILD_ID:
            info = existing.core.runtime_info()
            print(f"BIFROST_SASPRO_READY {json.dumps(info)}", flush=True)
            return info
        try:
            existing.cleanup()
        except Exception:
            pass

    slot_env = os.environ.get("BIFROST_SASPRO_SLOT", "").strip()
    preferred_slot = slot if (slot is not None and slot > 0) else (int(slot_env) if slot_env.isdigit() and int(slot_env) > 0 else None)
    chosen_slot = choose_slot(resolved_home, preferred_slot)

    core = SasproBridgeCore(ctx, home_dir=resolved_home, instance_id=chosen_slot)
    server = BifrostSasproServer(core)
    server.start()
    bridges[resolved_home] = server
    if resolved_home == resolve_saspro_home():
        setattr(ctx.app, "_bifrost_saspro_bridge", server)

    info = core.runtime_info()
    print(f"BIFROST_SASPRO_READY {json.dumps(info)}", flush=True)
    return info
