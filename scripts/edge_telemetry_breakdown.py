#!/usr/bin/env python3
"""Separate DriftGuard edge gate codes (401/402/403/429) from origin errors (499/500/502/503/504)."""

import argparse
import json
import re
import urllib.request
from collections import Counter, defaultdict

ACCESS_LOG_RE = re.compile(r'"[A-Z]+ ([^ ]+) HTTP/[^"]+" (\d{3}) ')

GATE_CODES = {401, 402, 403, 429}
ORIGIN_ERROR_CODES = {499, 500, 502, 503, 504}
SUCCESS_CODES = {200, 204}


def classify_nginx_log(log_path: str, tail_lines: int = 0) -> dict:
    """Parse Nginx access log and separate gate rejections from origin failures."""
    with open(log_path, "r", encoding="utf-8", errors="replace") as f:
        lines = f.readlines()
    if tail_lines > 0:
        lines = lines[-tail_lines:]

    totals = Counter()
    origin_by_path = defaultdict(Counter)
    gate_by_path = defaultdict(Counter)

    for line in lines:
        m = ACCESS_LOG_RE.search(line)
        if not m:
            continue
        path, code_str = m.group(1), m.group(2)
        code = int(code_str)
        route = "/" + path.lstrip("/").split("/", 1)[0].split("?", 1)[0]
        totals[code] += 1
        if code in ORIGIN_ERROR_CODES:
            origin_by_path[route][code] += 1
        elif code in GATE_CODES:
            gate_by_path[route][code] += 1

    ok_count = sum(totals[c] for c in SUCCESS_CODES)
    gate_count = sum(totals[c] for c in GATE_CODES)
    origin_err_count = sum(totals[c] for c in ORIGIN_ERROR_CODES)
    origin_denom = ok_count + origin_err_count
    origin_sla = (ok_count / origin_denom * 100.0) if origin_denom else 100.0

    return {
        "lines_scanned": len(lines),
        "success_2xx": ok_count,
        "gate_rejections": {
            "total": gate_count,
            "by_code": {str(c): totals[c] for c in sorted(GATE_CODES) if totals[c]},
            "top_routes": {
                r: dict(cnt)
                for r, cnt in sorted(gate_by_path.items(), key=lambda kv: sum(kv[1].values()), reverse=True)[:10]
            },
        },
        "origin_errors": {
            "total": origin_err_count,
            "by_code": {str(c): totals[c] for c in sorted(ORIGIN_ERROR_CODES) if totals[c]},
            "top_routes": {
                r: dict(cnt)
                for r, cnt in sorted(origin_by_path.items(), key=lambda kv: sum(kv[1].values()), reverse=True)[:10]
            },
        },
        "true_origin_availability_pct": round(origin_sla, 3),
    }


def fetch_haproxy_layer_metrics(metrics_url: str) -> dict:
    """Query HAProxy Prometheus exporter and separate frontend gate 4xx from backend 4xx/5xx."""
    with urllib.request.urlopen(metrics_url, timeout=3.0) as resp:
        text = resp.read().decode("utf-8", errors="replace")

    fe_4xx = 0
    fe_2xx = 0
    be_4xx = {}
    be_5xx = {}
    be_2xx = {}

    for line in text.splitlines():
        if line.startswith("#"):
            continue
        m_fe = re.match(r'^haproxy_frontend_http_responses_total\{proxy="fe_rpc",code="(\w+)"\}\s+(\d+)', line)
        if m_fe:
            code, val = m_fe.group(1), int(m_fe.group(2))
            if code == "2xx":
                fe_2xx = val
            elif code == "4xx":
                fe_4xx = val
        m_be = re.match(r'^haproxy_backend_http_responses_total\{proxy="([^"]+)",code="(\w+)"\}\s+(\d+)', line)
        if m_be:
            proxy, code, val = m_be.group(1), m_be.group(2), int(m_be.group(3))
            if code == "2xx" and val:
                be_2xx[proxy] = val
            elif code == "4xx" and val:
                be_4xx[proxy] = val
            elif code == "5xx" and val:
                be_5xx[proxy] = val

    upstream_4xx_total = sum(be_4xx.values())
    edge_gate_4xx = max(0, fe_4xx - upstream_4xx_total)
    return {
        "fe_rpc_2xx": fe_2xx,
        "fe_rpc_edge_gate_4xx": edge_gate_4xx,
        "upstream_4xx_total": upstream_4xx_total,
        "upstream_5xx_total": sum(be_5xx.values()),
        "backend_2xx": be_2xx,
        "backend_4xx": be_4xx,
        "backend_5xx": be_5xx,
    }


def main():
    parser = argparse.ArgumentParser(description="Separate DriftGuard edge gate codes from origin errors.")
    parser.add_argument("--log", default="/var/log/nginx/access.log", help="Path to Nginx access.log")
    parser.add_argument("--tail", type=int, default=0, help="Only inspect last N log lines (0 = all)")
    parser.add_argument("--haproxy-metrics", default="http://127.0.0.1:8404/metrics", help="HAProxy /metrics URL")
    args = parser.parse_args()

    out = {"nginx": classify_nginx_log(args.log, tail_lines=args.tail)}
    try:
        out["haproxy"] = fetch_haproxy_layer_metrics(args.haproxy_metrics)
    except Exception as exc:
        out["haproxy_error"] = str(exc)
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
