# DriftGuard Live Telemetry & Grant Reliability Snapshot

**Captured:** `2026-11-28T12:26:25Z` (Live OCI Edge Node `dg-node3` / `https://rpc.driftguard.live/status`)  
**Scope:** Post-fix verification across **16 EVM networks** (including Robinhood Chain Mainnet `4663` & Testnet `46630`), separating intentional edge access/rate-limit gates (`401`/`402`/`403`/`429`) from real origin/transport reliability errors (`499`/`500`/`502`/`503`/`504`).

---

## 1. Public Read-Only `/status` Snapshot (`https://rpc.driftguard.live/status`)

- **HTTP Response:** `200 OK` (`Cache-Control: public, max-age=10`, `X-DriftGuard-Gateway: HAProxy-L7`, `X-DriftGuard-Layer: origin-rpc`)
- **Aggregate Chain Readiness:**
  - `total_chains`: **16**
  - `healthy_chains`: **13**
  - `failover_ready_chains`: **13**
  - `degraded_chains`: **1** (`base`: upstream `base-rpc.publicnode.com` drifted `28` blocks / `mainnet.base.org` drifted `6` blocks vs reference `1rpc.io`)

### Separated Layer Telemetry (HAProxy Runtime Socket Summary)

| Layer | Metric | Observed Count / Value | Interpretation |
| :--- | :--- | ---: | :--- |
| **Origin RPC** | `responses_2xx` | `4,785` | Successful JSON-RPC / gateway responses (`16` chains active) |
| **Origin RPC** | `upstream_4xx` | `500` | 4xx returned by upstream RPC providers |
| **Origin RPC** | `origin_5xx` | `0` | Zero HAProxy `5xx` errors (`connection_errors: 0`, `response_errors: 0`) |
| **Origin RPC** | `availability_pct` | **`100.0%`** | `2xx / (2xx + origin_5xx)` across post-deploy HAProxy runtime window |
| **Edge Gate** | `gate_4xx` | `248` | Intentional HAProxy L7 access & rate-limit enforcement (`401`/`403`/`429`) |

---

## 2. Steady-State Nginx Edge Breakdown (`scripts/edge_telemetry_breakdown.py`)

Measured across the latest **1,000** steady-state Nginx access log requests immediately after deploying the 16-network Robinhood Chain configuration (with live HAProxy `fe_rpc_2xx: 7,153`, `fe_rpc_edge_gate_4xx: 410`, `upstream_5xx_total: 0`, and zero `502`/`503` errors):

| Category | Status Codes | Count | Share / Rate |
| :--- | :--- | ---: | :--- |
| **Valid Traffic (`2xx`)** | `200`, `204` | `884` | `88.40%` of total requests |
| **Edge Gate Rejections** | `403` (`88`), `429` (`6`) | `94` | Intentional public-tier write/filter/rate gates |
| **Origin / Transport Errors** | `499` (`22`), `502` (`0`), `503` (`0`) | **`22`** | **Zero `502`/`503` origin errors** (`499` client-side disconnects only) |
| **True Origin Availability SLA** | `2xx / (2xx + 499 + 5xx)` | — | **`97.572%`** |

### HAProxy Live Backend Counters (`edge_telemetry_breakdown.py` / `12:26Z`)

- `be_robinhood`: `3` `2xx`, `0` `4xx`, `0` `5xx` (verified live `eth_chainId` -> `0x1237`, `eth_blockNumber` -> `0x77390ac`)
- `be_robinhood_testnet`: `3` `2xx`, `0` `4xx`, `0` `5xx` (verified live `eth_chainId` -> `0xb626`, `eth_blockNumber` -> `0x9774086`)
- `upstream_5xx_total`: `0` across all 16 backends (`fe_rpc_2xx: 7,153`, `fe_rpc_edge_gate_4xx: 410`)

---

## 3. Per-Chain Live Readiness Snapshot (16 Networks from `/status`)

| Chain | ID | Backend | Primary Host | Fallback Host | Reference Host | Failover Ready |
| :--- | ---: | :--- | :--- | :--- | :--- | :---: |
| `arbitrum-one` | `42161` | `be_arb` | `arb1.arbitrum.io` (`HEALTHY`, drift 2) | `arbitrum-one-rpc.publicnode.com` (`HEALTHY`, drift 0) | `arb-mainnet.g.alchemy.com` (`HEALTHY`) | Yes |
| `arbitrum-nova` | `42170` | `be_nova` | `arbitrum-nova-rpc.publicnode.com` (`HEALTHY`, drift 0) | `arbitrum-nova.drpc.org` (`HEALTHY`, drift 0) | `lb.drpc.live` (`HEALTHY`) | Yes |
| `ethereum` | `1` | `be_eth` | `ethereum-rpc.publicnode.com` (`HEALTHY`, drift 0) | `eth.drpc.org` (`HEALTHY`, drift 0) | `rpc.flashbots.net` (`HEALTHY`) | Yes |
| `base` | `8453` | `be_base` | `base-rpc.publicnode.com` (`UNHEALTHY`, drift 28) | `mainnet.base.org` (`UNHEALTHY`, drift 6) | `1rpc.io` (`HEALTHY`) | No |
| `optimism` | `10` | `be_op` | `optimism-rpc.publicnode.com` (`HEALTHY`, drift 1) | `mainnet.optimism.io` (`HEALTHY`, drift 1) | `1rpc.io` (`HEALTHY`) | Yes |
| `polygon` | `137` | `be_pol` | `polygon-bor-rpc.publicnode.com` (`UNHEALTHY`, drift 2) | `polygon.drpc.org` (`HEALTHY`, drift 1) | `1rpc.io` (`HEALTHY`) | No (serving on fallback) |
| `bsc` | `56` | `be_bsc` | `bsc-dataseed.bnbchain.org` (`HEALTHY`, drift 4) | `bsc-rpc.publicnode.com` (`HEALTHY`, drift 4) | `1rpc.io` (`HEALTHY`) | Yes |
| `avax` | `43114` | `be_avax` | `api.avax.network` (`UNHEALTHY`, drift 0) | `avalanche-c-chain-rpc.publicnode.com` (`HEALTHY`, drift 2) | `1rpc.io` (`HEALTHY`) | No (serving on fallback) |
| `linea` | `59144` | `be_linea` | `rpc.linea.build` (`HEALTHY`, drift 0) | `linea-rpc.publicnode.com` (`HEALTHY`, drift 0) | `1rpc.io` (`HEALTHY`) | Yes |
| `scroll` | `534352` | `be_scroll` | `rpc.scroll.io` (`HEALTHY`, drift 0) | `scroll-rpc.publicnode.com` (`HEALTHY`, drift 0) | `1rpc.io` (`HEALTHY`) | Yes |
| `zksync` | `324` | `be_zksync` | `mainnet.era.zksync.io` (`HEALTHY`, drift 0) | `zksync.drpc.org` (`HEALTHY`, drift 0) | `1rpc.io` (`HEALTHY`) | Yes |
| `blast` | `81457` | `be_blast` | `blast.api.pocket.network` (`HEALTHY`, drift 0) | `lb.routeme.sh` (`HEALTHY`, drift 0) | `api-blast-mainnet-archive.n.dwellir.com` (`HEALTHY`) | Yes |
| `mantle` | `5000` | `be_mantle` | `rpc.mantle.xyz` (`HEALTHY`, drift 0) | `mantle-rpc.publicnode.com` (`HEALTHY`, drift 0) | `mantle.drpc.org` (`HEALTHY`) | Yes |
| `sonic` | `146` | `be_sonic` | `rpc.soniclabs.com` (`HEALTHY`, drift 3) | `sonic-rpc.publicnode.com` (`HEALTHY`, drift 1) | `1rpc.io` (`HEALTHY`) | Yes |
| `robinhood` | `4663` | `be_robinhood` | `robinhood.api.pocket.network` (`HEALTHY`, drift 0) | `robinhood-rpc.publicnode.com` (`HEALTHY`, drift 0) | `rpc.mainnet.chain.robinhood.com` (`HEALTHY`) | Yes |
| `robinhood-testnet` | `46630` | `be_robinhood_testnet` | `46630.rpc.thirdweb.com` (`HEALTHY`, drift 3) | `rpc.testnet.chain.robinhood.com` (`HEALTHY`, drift 3) | `robinhood-sepolia-rpc.publicnode.com` (`HEALTHY`) | Yes |

---

## 4. Verified Live Failover & Upstream Drills (`dg-node3`)

- **Robinhood Chain Mainnet (`be_robinhood`, Chain ID `4663` / `0x1237`):** Live primary (`robinhood.api.pocket.network`) -> `0x1237`; drained `be_robinhood/primary` to `maint` -> fallback (`robinhood-rpc.publicnode.com`) -> `0x1237`; restored `ready` (`failover_ready: true`, zero 429s).
- **Robinhood Chain Testnet (`be_robinhood_testnet`, Chain ID `46630` / `0xb626`):** Initial Goldsky demo endpoint hit intermittent HTTP `429` under `0.2s` probing, so primary + reference were upgraded to `46630.rpc.thirdweb.com` and `robinhood-sepolia-rpc.publicnode.com` (verified 15/15 HTTP `200` burst); drained primary to `maint` -> fallback (`rpc.testnet.chain.robinhood.com`) -> `0xb626`; restored `ready` (`failover_ready: true`, zero 429s).
- **Ethereum (`be_eth`) / Arbitrum One (`be_arb`) / Blast (`be_blast`):** Primary and fallback failovers verified with `0` HAProxy `5xx` responses across all backends.
