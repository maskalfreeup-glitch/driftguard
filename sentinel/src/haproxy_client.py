import asyncio
import logging
import os

logger = logging.getLogger("driftguard.haproxy")


async def send_haproxy_command(socket_path: str, command: str) -> str:
    """
    Sends a CLI command to the HAProxy UNIX domain socket and reads the response.
    Returns empty string if socket is unavailable or error occurs.
    """
    if not os.path.exists(socket_path):
        logger.debug(f"HAProxy socket at '{socket_path}' not found.")
        return ""

    try:
        reader, writer = await asyncio.open_unix_connection(socket_path)
        cmd_bytes = f"{command.strip()}\n".encode("utf-8")
        writer.write(cmd_bytes)
        await writer.drain()

        # HAProxy sends output and closes connection for one-shot commands
        chunks = []
        while True:
            chunk = await reader.read(8192)
            if not chunk:
                break
            chunks.append(chunk)
        writer.close()
        await writer.wait_closed()
        return b"".join(chunks).decode("utf-8", errors="replace")
    except Exception as e:
        logger.warning(f"Error communicating with HAProxy socket ({socket_path}): {e}")
        return ""


def _parse_stat_rows(raw_output: str) -> list[dict[str, str]]:
    """Parse HAProxy 'show stat' CSV output into header-keyed row dicts."""
    lines = [line.strip() for line in raw_output.splitlines() if line.strip()]
    if not lines:
        return []
    header_line = lines[0].lstrip("#").strip()
    headers = [h.strip() for h in header_line.split(",")]
    return [
        dict(zip(headers, [p.strip() for p in line.split(",")], strict=False))
        for line in lines[1:]
    ]


async def get_backend_stats(
    backend_name: str,
    socket_path: str = "/run/haproxy/admin.sock"
) -> dict[str, int]:
    """
    Connects to the HAProxy UNIX domain socket, sends 'show stat', and extracts:
    - total_requests ('stot')
    - current_in_flight ('scur')
    - http_2xx ('hrsp_2xx')
    - http_5xx ('hrsp_5xx')
    """
    default_stats = {
        "total_requests": 0,
        "current_in_flight": 0,
        "http_2xx": 0,
        "http_5xx": 0,
    }

    # Handle flexible argument order if socket_path and backend_name are reversed
    if backend_name.startswith("/") or "sock" in backend_name:
        socket_path, backend_name = backend_name, socket_path

    if not socket_path:
        socket_path = os.environ.get("HAPROXY_SOCKET_PATH", "/run/haproxy/admin.sock")

    if not os.path.exists(socket_path):
        logger.debug(f"HAProxy socket at '{socket_path}' not found for backend stats.")
        return default_stats

    try:
        raw_output = await send_haproxy_command(socket_path, "show stat")
        if not raw_output:
            return default_stats

        rows = _parse_stat_rows(raw_output)
        matching_rows = [row for row in rows if row.get("pxname") == backend_name]

        if not matching_rows:
            logger.debug(f"No HAProxy stat rows found matching backend '{backend_name}'.")
            return default_stats

        # Prefer aggregate BACKEND row, otherwise fallback to primary server row
        target_row = next((r for r in matching_rows if r.get("svname") == "BACKEND"), matching_rows[0])

        def _parse_int(val: str | None) -> int:
            try:
                return int(val) if val not in (None, "", "-") else 0
            except (ValueError, TypeError):
                return 0

        return {
            "total_requests": _parse_int(target_row.get("stot")),
            "current_in_flight": _parse_int(target_row.get("scur")),
            "http_2xx": _parse_int(target_row.get("hrsp_2xx")),
            "http_5xx": _parse_int(target_row.get("hrsp_5xx")),
        }
    except Exception as exc:
        logger.warning(f"Failed to query backend stats for '{backend_name}' from {socket_path}: {exc}")
        return default_stats


def _parse_stat_int(val: str | None) -> int:
    try:
        return int(val) if val not in (None, "", "-") else 0
    except (ValueError, TypeError):
        return 0


async def get_gateway_layer_summary(
    socket_path: str = "/run/haproxy/admin.sock",
) -> dict[str, dict[str, int | float]]:
    """
    Aggregate sanitized edge-gate vs origin-rpc counts from HAProxy UNIX socket stats.
    Exposes no internal IPs, hostnames, or raw per-socket stat rows.
    """
    empty_summary: dict[str, dict[str, int | float]] = {
        "origin_rpc": {
            "responses_2xx": 0,
            "upstream_4xx": 0,
            "origin_5xx": 0,
            "connection_errors": 0,
            "response_errors": 0,
            "availability_pct": 100.0,
        },
        "edge_gate": {
            "gate_4xx": 0,
        },
    }
    if not socket_path:
        socket_path = os.environ.get("HAPROXY_SOCKET_PATH", "/run/haproxy/admin.sock")
    if not os.path.exists(socket_path):
        return empty_summary

    try:
        raw_output = await send_haproxy_command(socket_path, "show stat")
        if not raw_output:
            return empty_summary
        rows = _parse_stat_rows(raw_output)
        fe_2xx = fe_4xx = fe_5xx = 0
        be_4xx = be_5xx = be_econ = be_eresp = 0

        for row in rows:
            px = row.get("pxname", "")
            sv = row.get("svname", "")
            if px == "fe_rpc" and sv == "FRONTEND":
                fe_2xx = _parse_stat_int(row.get("hrsp_2xx"))
                fe_4xx = _parse_stat_int(row.get("hrsp_4xx"))
                fe_5xx = _parse_stat_int(row.get("hrsp_5xx"))
            elif px.startswith("be_") and px not in {"be_vending", "be_sentinel"} and sv == "BACKEND":
                be_4xx += _parse_stat_int(row.get("hrsp_4xx"))
                be_5xx += _parse_stat_int(row.get("hrsp_5xx"))
                be_econ += _parse_stat_int(row.get("econ"))
                be_eresp += _parse_stat_int(row.get("eresp"))

        origin_5xx = max(be_5xx, fe_5xx)
        denom = fe_2xx + origin_5xx
        avail = round((fe_2xx / denom) * 100.0, 3) if denom > 0 else 100.0
        return {
            "origin_rpc": {
                "responses_2xx": fe_2xx,
                "upstream_4xx": be_4xx,
                "origin_5xx": origin_5xx,
                "connection_errors": be_econ,
                "response_errors": be_eresp,
                "availability_pct": avail,
            },
            "edge_gate": {
                "gate_4xx": max(0, fe_4xx - be_4xx),
            },
        }
    except Exception as exc:
        logger.warning(f"Failed to aggregate gateway layer summary from {socket_path}: {exc}")
        return empty_summary


async def can_safely_drain(socket_path: str, backend: str, server: str) -> bool:
    """
    Minimum-Healthy Guardrail: Verifies that draining `server` will not leave 0 active backends.
    If the peer server is already in MAINT, DOWN, or DRAIN state, returns False to preserve traffic.
    """
    peer = "fallback" if server == "primary" else "primary"
    try:
        raw_output = await send_haproxy_command(socket_path, "show stat")
        if not raw_output:
            return True
        for row in _parse_stat_rows(raw_output):
            if row.get("pxname") == backend and row.get("svname") == peer:
                peer_status = row.get("status", "").upper()
                if "MAINT" in peer_status or "DOWN" in peer_status or "DRAIN" in peer_status:
                    logger.warning(
                        "[MINIMUM_HEALTHY_TRIGGERED] Refusing to drain %s/%s because peer %s is in state '%s'",
                        backend, server, peer, peer_status
                    )
                    return False
        return True
    except Exception as e:
        logger.warning("Error checking peer state during drain guardrail: %s", e)
        return True


async def set_server_state(
    socket_path: str, backend: str, server: str, state: str, enforce_min_healthy: bool = True
) -> bool:
    """
    Dynamically update HAProxy server state via UNIX socket:
    'set server <backend>/<server> state maint'
    'set server <backend>/<server> state ready'
    Enforces minimum-healthy guardrail: refuses drain if peer is down/maint.
    """
    if (state not in {"ready", "maint"}
            or not backend
            or not backend[0].isalpha()
            or not all(char.isalnum() or char == "_" for char in backend)):
        logger.error("Rejected invalid HAProxy state command")
        return False
    if server not in {"primary", "fallback"}:
        logger.error("Rejected invalid HAProxy server name")
        return False
    if not os.path.exists(socket_path):
        logger.error("HAProxy admin socket is unavailable; failed to update %s/%s", backend, server)
        return False

    # Minimum-healthy guardrail: refuse to drain last healthy backend
    if state == "maint" and enforce_min_healthy:
        if not await can_safely_drain(socket_path, backend, server):
            logger.error(
                "[FAIL-OPEN GUARDRAIL] Refused drain on %s/%s to prevent total backend blackout.",
                backend, server
            )
            return False

    cmd = f"set server {backend}/{server} state {state}"
    resp = await send_haproxy_command(socket_path, cmd)
    if any(error in resp for error in ("No such server", "No such backend", "Unknown command", "Permission denied")):
        logger.error(f"HAProxy rejected command '{cmd}': {resp.strip()}")
        return False
    logger.debug("HAProxy socket state updated: %s", cmd)
    return True
