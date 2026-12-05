import os
from pydantic import BaseModel

class TierConfig(BaseModel):
    name: str
    price_usdc: float
    amount_atomic: str  # 6 decimals
    duration_seconds: int
    rate_limit_rps: int
    description: str

TIERS = {
    "micro": TierConfig(
        name="micro",
        price_usdc=0.10,
        amount_atomic="100000",
        duration_seconds=3600,       # 1 hour
        rate_limit_rps=150,
        description="1-Hour Pro Key (150 RPS + eth_sendRawTransaction write access)"
    ),
    "day": TierConfig(
        name="day",
        price_usdc=1.00,
        amount_atomic="1000000",
        duration_seconds=86400,      # 24 hours
        rate_limit_rps=300,
        description="24-Hour Pro Key (300 RPS + eth_sendRawTransaction write access)"
    ),
    "month": TierConfig(
        name="month",
        price_usdc=25.00,
        amount_atomic="25000000",
        duration_seconds=2592000,    # 30 days
        rate_limit_rps=300,
        description="30-Day Pro Key (300 RPS + eth_sendRawTransaction write access)"
    )
}

DEFAULT_PAYMENT_NETWORK = "eip155:42161"

ACCEPTED_NETWORKS = {
    "eip155:42161": {
        "chain_name": "Arbitrum One",
        "asset": "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
        "symbol": "USDC",
        "decimals": 6
    },
    "eip155:8453": {
        "chain_name": "Base Mainnet",
        "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        "symbol": "USDC",
        "decimals": 6
    },
    "eip155:137": {
        "chain_name": "Polygon PoS",
        "asset": "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
        "symbol": "USDC",
        "decimals": 6
    }
}

DISCORD_WEBHOOK_URL = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()

X402_PAY_TO_ADDRESS = os.environ.get(
    "X402_PAY_TO_ADDRESS",
    "0x881C9c7D5bCAcb5fcEAfD12299756d4C38CCE20b"
).strip()

X402_FACILITATOR_URL = os.environ.get(
    "X402_FACILITATOR_URL",
    "https://facilitator.payai.network"
).strip()

X402_FACILITATOR_FALLBACK_URL = os.environ.get(
    "X402_FACILITATOR_FALLBACK_URL",
    "https://api.developer.coinbase.com/rpc/v1/facilitator"
).strip()

HAPROXY_SOCKET_PATH = os.environ.get("HAPROXY_SOCKET_PATH", "/var/run/haproxy/admin.sock")
PRO_KEYS_MAP_PATH = os.environ.get("PRO_KEYS_MAP_PATH", "/etc/haproxy/pro_keys.map")
PRO_KEYS_DATA_PATH = os.environ.get("PRO_KEYS_DATA_PATH", "/data/pro_keys.json")
CLAIMED_TXS_DATA_PATH = os.environ.get("CLAIMED_TXS_DATA_PATH", "/data/claimed_txs.json")
RPC_GATEWAY_URL = os.environ.get("RPC_GATEWAY_URL", "http://driftguard-proxy:8545").rstrip("/")

TRANSFER_EVENT_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

USDC_CONTRACTS = {
    "arbitrum": "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    "base": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "polygon": "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
}
