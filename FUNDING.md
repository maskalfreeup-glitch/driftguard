# DriftGuard Funding & 12-Week Engineering Roadmap (v0.4.2)

**DriftGuard** (`v0.4.2`, MIT License) is an open-source, ultra-low-footprint (`<45 MB` RAM) **out-of-band consensus sentinel and L7 HAProxy failover gateway** engineered for **Arbitrum Nitro, Orbit L3 chains, ERC-4337 bundlers, and transaction relayers**.

This document outlines the engineering roadmap and cost categories for ecosystem grant applications and infrastructure sponsorships. *No grant is assumed or awarded by this plan.*

---

## Current Baseline (Verified in `main`)

- **Dual-Plane Ingress Topology:** Decouples L7 JSON-RPC transport (HAProxy 2.8 HTTP/WebSocket data plane) from out-of-band consensus probing (FastAPI + `asyncio` + Redis control plane) with UNIX socket draining and zero client SDK changes.
- **Deterministic Chaos Benchmark (`make test-chaos`):** Verified under continuous `200–400 req/s` load against Arbitrum Nitro `250 ms` block heads:
  - **Detection Latency:** `132.51 ms` (`<350 ms` target, tripped at `>=4` blocks / `K=3` ticks)
  - **Recovery Latency:** `259.68 ms` (`M=5` consecutive synced ticks)
  - **False-Positive Drains:** `0` across baseline load (`~285.2 req/s`) and outlier reference lag injection (`2/3` majority isolation)
  - **Cutover Errors:** `0 (0.0%)` HTTP `5xx` responses / dropped TCP connections
- **Public Reference Testbed:** Live zero-cost demonstration gateway at [`driftguard.live`](https://driftguard.live) and [`rpc.driftguard.live`](https://rpc.driftguard.live) serving 16 EVM routes (`200 ms` consensus probes) with public `/status` and `/healthz` diagnostics.

---

## 12-Week Engineering Roadmap

### Weeks 1–4 — Nitro & Orbit Consensus Signal Hardening
- Extend sentinel probes beyond `eth_blockNumber` tip height to track method-level health (`eth_call`, `eth_sendRawTransaction`, `eth_getTransactionReceipt`) and chain-ID/genesis invariants per backend.
- Add L1/L2 batch-posting and sequencer-feed health signals for Arbitrum Nitro & Orbit deployments so finality lag is never inferred from block height alone.
- Expand deterministic fault-injection suites (`make test-chaos`) to cover WebSocket connection migration, partial RPC degradation, and multi-reference partition drills.

### Weeks 5–8 — Operator Sidecar Packaging & Telemetry
- Harden standalone `<45 MB` RAM deployment artifacts (Docker Compose, Kubernetes/Helm sidecar manifests, and `systemd` service units) for Orbit L3 validators, session relayers, and paymasters.
- Expose Prometheus / OpenMetrics exporters covering consensus drift delta, UNIX socket drain duration, `2/3` quorum outlier rejections, and separated `origin-rpc` vs. `edge-gate` traffic counts.
- Ship non-interactive preflight validation (`driftguard check`) and automated failover verification drills (`./scripts/test_failover.sh`).

### Weeks 9–12 — Ecosystem Compatibility & Production Audit
- Publish a verified Rollup & RPC Client Compatibility Matrix across Arbitrum One, Arbitrum Nova, Orbit L3s, and major EVM L2 networks.
- Complete an independent security and fail-closed review of HAProxy UNIX socket control paths, sentinel hysteresis FSM transitions, and rate-limiting isolation.
- Publish operator onboarding runbooks and maintain the [`rpc.driftguard.live`](https://rpc.driftguard.live) reference testbed with public telemetry snapshots.

---

## Deliverables & Reporting

Each milestone produces:
1. Merged, CI-verified code and deterministic chaos/unit test evidence (`pytest`, `go test`, `make test-chaos`).
2. Updated operator documentation and tagged releases (`CHANGELOG` / GitHub Releases).
3. Public milestone reports covering completed deliverables, measured benchmark results, infrastructure spend by category, and open risks.

---

## Cost Categories

- **Maintainer Engineering & Security Review:** Core sentinel/HAProxy development, chaos testbed maintenance, and independent fail-closed review.
- **CI & Deterministic Chaos Infrastructure:** Ephemeral multi-node testbeds for continuous `200–400 req/s` fault-injection benchmarks.
- **Multi-Provider RPC Anchor Access:** Diverse upstream and reference RPC endpoints across Arbitrum Nitro, Orbit, and EVM networks for repeatable evaluation.
- **Reference Testbed & Operator Documentation:** Compute/ingress upkeep for `driftguard.live` / `rpc.driftguard.live` and Orbit deployment guides.

*Specific budget figures should be tailored to the target ecosystem grant program's term and infrastructure scope.*

---

## Archived Dossiers & Sponsorship

- **Archived Proposals & Audits:** [`docs/archive/`](docs/archive/) (including [`ARBITRUM_GRANT_PROPOSAL.md`](docs/archive/ARBITRUM_GRANT_PROPOSAL.md))
- **Live Telemetry Snapshot:** [`docs/GRANT_TELEMETRY_SNAPSHOT.md`](docs/GRANT_TELEMETRY_SNAPSHOT.md) · [`https://rpc.driftguard.live/status`](https://rpc.driftguard.live/status)
- **Sponsor Ongoing Infrastructure:** [Patreon](https://patreon.com/maskal) · [GitHub Sponsors](https://github.com/sponsors/maskalfreeup-glitch) · [driftguard.live](https://driftguard.live)
