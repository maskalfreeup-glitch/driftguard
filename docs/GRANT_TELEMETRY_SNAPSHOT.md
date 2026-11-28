# DriftGuard Live Telemetry & Grant Reliability Snapshot

**Captured:** `2026-11-28T09:24:35Z` (Live OCI Edge Node `dg-node3` / `https://rpc.driftguard.live/status`)  
**Scope:** Post-fix verification separating intentional edge access/rate-limit gates (`401`/`402`/`403`/`429`) from real origin/transport reliability errors (`499`/`500`/`502`/`503`/`504`).

---

## 1. Public Read-Only `/status` Snapshot (`https://rpc.driftguard.live/status`)

- **HTTP Response:** `200 OK` (`Cache-Control: public, max-age=10`, `X-DriftGuard-Gateway: HAProxy-L7`, `X-DriftGuard-Layer: origin-rpc`)
- **Aggregate Chain Readiness:**
  - `total_chains`: **14**
  - `healthy_chains`: **12**
  - `failover_ready_chains`: **12**
  - `degraded_chains`: **1** (`base`: upstream `base-rpc.publicnode.com` / `mainnet.base.org` drifted 10 blocks behind reference)

### Separated Layer Telemetry (HAProxy Runtime Socket Summary)

| Layer | Metric | Observed Count / Value | Interpretation |
| :--- | :--- | ---: | :--- |
| **Origin RPC** | `responses_2xx` | `16,791` | Successful JSON-RPC / gateway responses |
| **Origin RPC** | `upstream_4xx` | `2,005` | 4xx returned by upstream RPC providers (e.g., upstream 429s) |
| **Origin RPC** | `origin_5xx` | `1,123` | Origin/startup connection errors (`connection_errors: 1,123`, `response_errors: 0`) |
| **Origin RPC** | `availability_pct` | **`93.731%`** | `2xx / (2xx + origin_5xx)` across full HAProxy uptime window |
| **Edge Gate** | `gate_4xx` | `1,091` | Intentional HAProxy L7 access & rate-limit enforcement (`401`/`403`/`429`) |

---

## 2. Post-Fix Steady-State Nginx Edge Breakdown (`scripts/edge_telemetry_breakdown.py`)

Measured across the latest **5,000** Nginx access log requests after raising `worker_connections` from `768` to `4096` (`worker_rlimit_nofile 16384`), adding HAProxy `retries 2` / `option redispatch` / `timeout queue 15000ms` / `timeout check 3000ms`, and fixing conditional failover paths:

| Category | Status Codes | Count | Share / Rate |
| :--- | :--- | ---: | :--- |
| **Valid Traffic (`2xx`)** | `200`, `204` | `4,000` | `80.00%` of total requests |
| **Edge Gate Rejections** | `403` (`403`), `429` (`581`) | `984` | Intentional public-tier write/filter/rate gates |
| **Origin / Transport Errors** | `499` (`15`), `502` (`0`), `503` (`0`) | **`15`** | **Zero `502`/`503` origin errors**; `499` client disconnects down from `311/10k` to `15/5k` |
| **True Origin Availability SLA** | `2xx / (2xx + 499 + 5xx)` | — | **`99.626%`** |

### Full-Log Historical Baseline (`3,328,253` Requests)

| Category | Count | Details |
| :--- | ---: | :--- |
| `success_2xx` | `2,654,280` | `200` / `204` |
| `gate_rejections` | `439,429` | `401`: `38`, `402`: `639`, `403`: `271,250`, `429`: `167,502` |
| `origin_errors` | `232,769` | `499`: `123,364`, `500`: `9`, `502`: `21,841`, `503`: `87,482`, `504`: `73` |
| `true_origin_availability_pct` | `91.937%` | Includes pre-hardening periods before Nginx/HAProxy/fallback upgrades |

---

## 3. Per-Chain Live Readiness Snapshot (from `/status`)

| Chain | ID | Backend | Primary Host | Fallback Host | Reference Host | Failover Ready |
| :--- | ---: | :--- | :--- | :--- | :--- | :---: |
| `arbitrum-one` | `42161` | `be_arb` | `arb1.arbitrum.io` (`HEALTHY`, drift 2) | `arbitrum-one-rpc.publicnode.com` (`HEALTHY`, drift 0) | `arb-mainnet.g.alchemy.com` (`HEALTHY`) | Yes |
| `arbitrum-nova` | `42170` | `be_nova` | `arbitrum-nova-rpc.publicnode.com` (`HEALTHY`, drift 0) | `arbitrum-nova.drpc.org` (`HEALTHY`, drift 0) | `lb.drpc.live` (`HEALTHY`) | Yes |
| `ethereum` | `1` | `be_eth` | `ethereum-rpc.publicnode.com` (`HEALTHY`, drift 0) | `eth.drpc.org` (`HEALTHY`, drift 0) | `rpc.flashbots.net` (`HEALTHY`) | Yes |
| `base` | `8453` | `be_base` | `base-rpc.publicnode.com` (`UNHEALTHY`, drift 10) | `mainnet.base.org` (`UNHEALTHY`, drift 10) | `1rpc.io` (`HEALTHY`) | No |
| `optimism` | `10` | `be_op` | `optimism-rpc.publicnode.com` (`HEALTHY`, drift 1) | `mainnet.optimism.io` (`HEALTHY`, drift 1) | `1rpc.io` (`HEALTHY`) | Yes |
| `polygon` | `137` | `be_pol` | `polygon-bor-rpc.publicnode.com` (`HEALTHY`, drift 1) | `polygon.drpc.org` (`HEALTHY`, drift 1) | `1rpc.io` (`HEALTHY`) | Yes |
| `bsc` | `56` | `be_bsc` | `bsc-dataseed.bnbchain.org` (`HEALTHY`, drift 4) | `bsc-rpc.publicnode.com` (`HEALTHY`, drift 3) | `1rpc.io` (`HEALTHY`) | Yes |
| `avax` | `43114` | `be_avax` | `api.avax.network` (`HEALTHY`, drift 3) | `avalanche-c-chain-rpc.publicnode.com` (`HEALTHY`, drift 2) | `1rpc.io` (`HEALTHY`) | Yes |
| `linea` | `59144` | `be_linea` | `rpc.linea.build` (`HEALTHY`, drift 0) | `linea-rpc.publicnode.com` (`HEALTHY`, drift 0) | `1rpc.io` (`HEALTHY`) | Yes |
| `scroll` | `534352` | `be_scroll` | `rpc.scroll.io` (`UNHEALTHY`, probe HTTP 429) | `scroll-rpc.publicnode.com` (`HEALTHY`, drift 0) | `1rpc.io` (`HEALTHY`) | No (serving on fallback) |
| `zksync` | `324` | `be_zksync` | `mainnet.era.zksync.io` (`HEALTHY`, drift 0) | `zksync.drpc.org` (`HEALTHY`, drift 0) | `1rpc.io` (`HEALTHY`) | Yes |
| `blast` | `81457` | `be_blast` | `blast.api.pocket.network` (`HEALTHY`, drift 0) | `lb.routeme.sh` (`HEALTHY`) | `api-blast-mainnet-archive.n.dwellir.com` (`HEALTHY`) | Yes |
| `mantle` | `5000` | `be_mantle` | `rpc.mantle.xyz` (`HEALTHY`, drift 1) | `mantle-rpc.publicnode.com` (`HEALTHY`, drift 1) | `mantle.drpc.org` (`HEALTHY`) | Yes |
| `sonic` | `146` | `be_sonic` | `rpc.soniclabs.com` (`HEALTHY`, drift 0) | `sonic-rpc.publicnode.com` (`HEALTHY`, drift 0) | `1rpc.io` (`HEALTHY`) | Yes |

---

## 4. Verified Live Failover Drills (`dg-node3`)

- **Ethereum (`be_eth`):** Primary (`ethereum-rpc.publicnode.com` `/`) -> `0x1`; drained `be_eth/primary` to `maint` -> fallback (`eth.drpc.org` `/`) -> `0x1`; restored `ready`.
- **Arbitrum One (`be_arb`):** Primary (`arb1.arbitrum.io` `/rpc`) -> `0xa4b1`; drained `be_arb/primary` to `maint` -> fallback (`arbitrum-one-rpc.publicnode.com` `/`) -> `0xa4b1`; restored `ready`.
- **Blast (`be_blast`):** Replaced permanently rate-limited Dwellir fallback with `https://lb.routeme.sh/rpc/evm/81457`; Sentinel fallback HTTP-429 guard keeps `be_blast/fallback` `ready` (`failover_ready: true`) instead of draining it to `MAINT`.
