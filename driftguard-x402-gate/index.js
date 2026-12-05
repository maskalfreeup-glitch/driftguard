import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { x402ResourceServer, HTTPFacilitatorClient } from '@x402/core/server';
import { ExactEvmScheme } from '@x402/evm';
import { decodePaymentSignatureHeader, encodePaymentResponseHeader } from '@x402/core/http';
import {
  parseTransaction,
  recoverTransactionAddress,
  keccak256,
  encodePacked,
  concat,
  pad,
  toHex
} from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ==========================================
// CONFIGURATION
// ==========================================
const PORT = parseInt(process.env.PORT || '8540', 10);
const HOST = process.env.HOST || '127.0.0.1';
const HA_PROXY_URL = process.env.HA_PROXY_URL || 'http://127.0.0.1:8546';
const PAY_TO_ADDRESS = (process.env.PAY_TO_ADDRESS || '0x881C9c7D5bCAcb5fcEAfD12299756d4C38CCE20b').toLowerCase();
const FACILITATOR_URL = process.env.FACILITATOR_URL || 'https://facilitator.payai.network';
const FREE_RPS_LIMIT = parseInt(process.env.FREE_RPS_LIMIT || '15', 10);
const BURST_PASS_QUOTA = 100000;
const BURST_PASS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PASSES_FILE = path.join(DATA_DIR, 'passes.json');
const SALT = process.env.DRIFTGUARD_SALT || 'dg_salt_driftguard_live_2026';
const FLASHBOTS_RELAY_URL = 'https://relay.flashbots.net';

// Supported Chains
const CHAIN_CONFIG = {
  arb: { chainId: 42161, name: 'Arbitrum One', rpcPath: '/arb' },
  eth: { chainId: 1, name: 'Ethereum Mainnet', rpcPath: '/eth' },
  base: { chainId: 8453, name: 'Base Mainnet', rpcPath: '/base' },
  nova: { chainId: 42170, name: 'Arbitrum Nova', rpcPath: '/nova' }
};

// USDC Token Contracts (6 decimals)
const ARB_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831'.toLowerCase();
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'.toLowerCase();
const POLYGON_USDC = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'.toLowerCase();
const ARB_USDC_CHECKSUM = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const BASE_USDC_CHECKSUM = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const POLYGON_USDC_CHECKSUM = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359';
const DEFAULT_PAYMENT_NETWORK = 'eip155:42161';
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const PADDED_PAY_TO = '0x000000000000000000000000' + PAY_TO_ADDRESS.replace(/^0x/, '');

// ERC-4337 v0.7 Constants
const ENTRYPOINT_V07 = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';
const BASE_PAYMASTER_ADDRESS = (process.env.BASE_PAYMASTER_ADDRESS || '0x6273c5011933a5989b5c3ff9010eb3f120e2e501').toLowerCase();
const ARB_PAYMASTER_ADDRESS = (process.env.ARB_PAYMASTER_ADDRESS || '0x6273c5011933a5989b5c3ff9010eb3f120e2e501').toLowerCase();

// ==========================================
// KEY MANAGEMENT (Attestor & Paymaster Signer)
// ==========================================
function loadOrCreateKey(primaryPath, fallbackPath) {
  try {
    if (fs.existsSync(primaryPath)) {
      return fs.readFileSync(primaryPath, 'utf8').trim();
    }
  } catch {}

  try {
    if (fs.existsSync(fallbackPath)) {
      return fs.readFileSync(fallbackPath, 'utf8').trim();
    }
  } catch {}

  const newKey = generatePrivateKey();
  let written = false;

  try {
    const primaryDir = path.dirname(primaryPath);
    if (!fs.existsSync(primaryDir)) fs.mkdirSync(primaryDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(primaryPath, `${newKey}\n`, { mode: 0o600 });
    written = true;
  } catch {}

  if (!written) {
    try {
      const fallbackDir = path.dirname(fallbackPath);
      if (!fs.existsSync(fallbackDir)) fs.mkdirSync(fallbackDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(fallbackPath, `${newKey}\n`, { mode: 0o600 });
    } catch (e) {
      console.warn(`[x402-gate] Could not persist key to disk, using in-memory: ${e.message}`);
    }
  }

  return newKey;
}

const attestorKeyHex = loadOrCreateKey(
  '/etc/driftguard/attestor.key',
  path.join(DATA_DIR, 'attestor.key')
);
const attestorAccount = privateKeyToAccount(attestorKeyHex.startsWith('0x') ? attestorKeyHex : `0x${attestorKeyHex}`);

const paymasterKeyHex = loadOrCreateKey(
  '/etc/driftguard/paymaster-signer.key',
  path.join(DATA_DIR, 'paymaster-signer.key')
);
const paymasterSignerAccount = privateKeyToAccount(paymasterKeyHex.startsWith('0x') ? paymasterKeyHex : `0x${paymasterKeyHex}`);

console.log(`[x402-gate] Attestor Address: ${attestorAccount.address}`);
console.log(`[x402-gate] Paymaster Signer Address: ${paymasterSignerAccount.address}`);

// ==========================================
// x402 RESOURCE SERVER INITIALIZATION
// ==========================================
const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
const resourceServer = new x402ResourceServer(facilitatorClient);
const exactScheme = new ExactEvmScheme();
resourceServer.register('eip155:42161', exactScheme);
resourceServer.register('eip155:8453', exactScheme);
resourceServer.register('eip155:137', exactScheme);

const ACCEPTED_USDC_ASSETS = {
  'eip155:42161': ARB_USDC_CHECKSUM,
  'eip155:8453': BASE_USDC_CHECKSUM,
  'eip155:137': POLYGON_USDC_CHECKSUM
};

function buildBurstRequirements(network = DEFAULT_PAYMENT_NETWORK) {
  const net = ACCEPTED_USDC_ASSETS[network] ? network : DEFAULT_PAYMENT_NETWORK;
  return {
    scheme: 'exact',
    network: net,
    price: '$0.50',
    amount: '500000',
    asset: ACCEPTED_USDC_ASSETS[net],
    payTo: PAY_TO_ADDRESS,
    maxTimeoutSeconds: 300,
    extra: {
      name: 'DriftGuard 100k Burst Pass',
      description: '100,000 RPC requests valid for 24 hours across all endpoints on rpc.driftguard.live',
      decimals: 6
    }
  };
}

function buildAttestationRequirements(network = DEFAULT_PAYMENT_NETWORK) {
  const net = ACCEPTED_USDC_ASSETS[network] ? network : DEFAULT_PAYMENT_NETWORK;
  return {
    scheme: 'exact',
    network: net,
    price: '$0.01',
    amount: '10000',
    asset: ACCEPTED_USDC_ASSETS[net],
    payTo: PAY_TO_ADDRESS,
    maxTimeoutSeconds: 300,
    extra: {
      name: 'DriftGuard Consensus Attestation Proof',
      description: 'Cryptographically signed multi-node consensus attestation for verified state roots',
      decimals: 6
    }
  };
}

// Burst Pass Requirements ($0.50 USDC on Arbitrum One by default for 100k requests)
const paymentRequirements = buildBurstRequirements('eip155:42161');

const PAYMENT_REQUIRED_HEADER = Buffer.from(JSON.stringify({
  x402Version: 2,
  scheme: 'exact',
  network: 'eip155:42161',
  price: '$0.50',
  amount: '500000',
  asset: ARB_USDC_CHECKSUM,
  payTo: PAY_TO_ADDRESS,
  facilitator: FACILITATOR_URL,
  accepts: [
    buildBurstRequirements('eip155:42161'),
    buildBurstRequirements('eip155:8453'),
    buildBurstRequirements('eip155:137')
  ]
})).toString('base64');

// Consensus Attestation Payment Requirements ($0.01 USDC on Arbitrum One by default per proof)
const attestationPaymentRequirements = buildAttestationRequirements('eip155:42161');

const ATTESTATION_PAYMENT_REQUIRED_HEADER = Buffer.from(JSON.stringify({
  x402Version: 2,
  scheme: 'exact',
  network: 'eip155:42161',
  price: '$0.01',
  amount: '10000',
  asset: ARB_USDC_CHECKSUM,
  payTo: PAY_TO_ADDRESS,
  facilitator: FACILITATOR_URL,
  accepts: [
    buildAttestationRequirements('eip155:42161'),
    buildAttestationRequirements('eip155:8453'),
    buildAttestationRequirements('eip155:137')
  ]
})).toString('base64');

// ==========================================
// IN-MEMORY STATE & PERSISTENCE
// ==========================================
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const activePassesByToken = new Map();
const activePassesByIp = new Map();
const addressToToken = new Map();
const processedTxs = new Set();
const ipWindow = new Map();
const recentTxs = [];

function deriveApiKey(senderAddress) {
  const norm = senderAddress.toLowerCase();
  const hash = crypto.createHash('sha256').update(norm + SALT).digest('hex');
  return `dg_${hash.slice(0, 32)}`;
}

function loadPassesFromDisk() {
  try {
    if (!fs.existsSync(PASSES_FILE)) return;
    const raw = fs.readFileSync(PASSES_FILE, 'utf8');
    const data = JSON.parse(raw);
    const now = Date.now();

    if (Array.isArray(data.passes)) {
      for (const p of data.passes) {
        if (!p.expiresAt || p.expiresAt > now) {
          activePassesByToken.set(p.token, p);
          if (p.clientIp) activePassesByIp.set(p.clientIp, p);
          if (p.address) addressToToken.set(p.address.toLowerCase(), p.token);
        }
      }
    }

    if (Array.isArray(data.processedTxs)) {
      for (const tx of data.processedTxs) {
        processedTxs.add(tx);
      }
    }

    if (Array.isArray(data.recentTxs)) {
      recentTxs.push(...data.recentTxs);
    }

    console.log(`[x402-gate] Loaded ${activePassesByToken.size} active passes and ${processedTxs.size} processed txs from disk.`);
  } catch (err) {
    console.error('[x402-gate] Failed to load passes from disk:', err.message);
  }
}

function savePassesToDiskSync() {
  try {
    const passes = Array.from(activePassesByToken.values());
    const txArray = Array.from(processedTxs);
    const payload = JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      passes,
      processedTxs: txArray.slice(-10000),
      recentTxs: recentTxs.slice(-100)
    }, null, 2);

    const tempFile = `${PASSES_FILE}.tmp.${Date.now()}`;
    fs.writeFileSync(tempFile, payload, 'utf8');
    fs.renameSync(tempFile, PASSES_FILE);
  } catch (err) {
    console.error('[x402-gate] Failed to save passes to disk:', err.message);
  }
}

loadPassesFromDisk();

// 60-Second Memory Hygiene Cleanup
setInterval(() => {
  const now = Date.now();

  for (const [ip, record] of ipWindow.entries()) {
    if (now - record.windowStart > 10000) {
      ipWindow.delete(ip);
    }
  }

  let expiredCount = 0;
  for (const [token, pass] of activePassesByToken.entries()) {
    if (pass.expiresAt && pass.expiresAt <= now && pass.quotaRemaining <= 0) {
      activePassesByToken.delete(token);
      if (pass.clientIp) activePassesByIp.delete(pass.clientIp);
      if (pass.address) addressToToken.delete(pass.address.toLowerCase());
      expiredCount++;
    }
  }

  if (expiredCount > 0) {
    savePassesToDiskSync();
  }
}, 60000);

// ==========================================
// RATE LIMITING & CLIENT IP EXTRACTION
// ==========================================
function getClientIp(c) {
  const cfIp = c.req.header('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const xff = c.req.header('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return '127.0.0.1';
}

function checkFreeRateLimit(ip) {
  const now = Date.now();
  let record = ipWindow.get(ip);
  if (!record || (now - record.windowStart) >= 1000) {
    record = { windowStart: now, count: 1 };
    ipWindow.set(ip, record);
    return true;
  }

  if (record.count < FREE_RPS_LIMIT) {
    record.count++;
    return true;
  }

  return false;
}

function parsePaymentSignature(headerVal) {
  if (!headerVal) throw new Error('Missing payment header');
  const cleaned = headerVal.trim();
  if (cleaned.startsWith('{')) {
    return JSON.parse(cleaned);
  }
  return decodePaymentSignatureHeader(cleaned);
}

// ==========================================
// ON-CHAIN USDC CREDIT WATCHER
// ==========================================
let lastBaseBlock = null;
let lastArbBlock = null;

async function pollChainUsdc(chainKey, rpcSubPath, usdcContract, getLastBlock, setLastBlock) {
  try {
    const blockNumRes = await fetch(`${HA_PROXY_URL}${rpcSubPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 })
    });
    const blockNumJson = await blockNumRes.json();
    if (!blockNumJson.result) return;
    const currentBlock = parseInt(blockNumJson.result, 16);

    let fromBlock = getLastBlock();
    if (fromBlock === null) {
      fromBlock = currentBlock - 30; // Scan recent 30 blocks initially
    } else {
      fromBlock = fromBlock + 1;
    }

    if (fromBlock > currentBlock) return;
    if (currentBlock - fromBlock > 2000) fromBlock = currentBlock - 2000;

    const logsRes = await fetch(`${HA_PROXY_URL}${rpcSubPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'eth_getLogs',
        params: [{
          address: usdcContract,
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: `0x${currentBlock.toString(16)}`,
          topics: [TRANSFER_TOPIC, null, PADDED_PAY_TO]
        }],
        id: 2
      })
    });

    const logsJson = await logsRes.json();
    if (Array.isArray(logsJson.result)) {
      for (const log of logsJson.result) {
        const txHash = log.transactionHash;
        if (processedTxs.has(txHash)) continue;

        let fromAddr = '0x' + log.topics[1].slice(26).toLowerCase();
        let rawAmount = BigInt(log.data);
        let usdcValue = Number(rawAmount) / 1e6;

        if (usdcValue <= 0) continue;

        const creditedRequests = Math.floor(usdcValue * 100000);
        const apiKey = deriveApiKey(fromAddr);
        const now = Date.now();

        let pass = activePassesByToken.get(apiKey);
        if (!pass) {
          pass = {
            token: apiKey,
            clientIp: null,
            address: fromAddr,
            quotaRemaining: creditedRequests,
            totalQuota: creditedRequests,
            totalUsdcPaid: usdcValue,
            createdAt: now,
            expiresAt: null,
            settlementTx: txHash
          };
          activePassesByToken.set(apiKey, pass);
          addressToToken.set(fromAddr, apiKey);
        } else {
          pass.quotaRemaining += creditedRequests;
          pass.totalQuota += creditedRequests;
          pass.totalUsdcPaid = (pass.totalUsdcPaid || 0) + usdcValue;
          pass.address = fromAddr;
        }

        processedTxs.add(txHash);
        recentTxs.unshift({
          chain: chainKey,
          txHash,
          address: fromAddr,
          apiKey,
          usdcAmount: usdcValue,
          creditedRequests,
          timestamp: new Date().toISOString()
        });

        if (recentTxs.length > 100) recentTxs.pop();
        console.log(`[x402-gate] Credited ${creditedRequests} requests to ${apiKey} (${fromAddr}) for $${usdcValue.toFixed(2)} USDC on ${chainKey}`);
      }
      savePassesToDiskSync();
    }
    setLastBlock(currentBlock);
  } catch (err) {
    // Non-fatal logging for background watcher
  }
}

// Start Background Watcher (every 10s)
setInterval(async () => {
  await pollChainUsdc('base', '/base', BASE_USDC, () => lastBaseBlock, (v) => { lastBaseBlock = v; });
  await pollChainUsdc('arbitrum', '/arb', ARB_USDC, () => lastArbBlock, (v) => { lastArbBlock = v; });
}, 10000);

// ==========================================
// ORDER FLOW AUCTION (OFA) MEV-SHARE HOOK
// ==========================================
async function handleMevShareSubmission(c, rawTx, reqId) {
  let senderAddress = PAY_TO_ADDRESS;

  try {
    const recovered = await recoverTransactionAddress({ serializedTransaction: rawTx });
    if (recovered) {
      senderAddress = recovered.toLowerCase();
    }
  } catch (err) {
    console.warn('[x402-gate] OFA sender recovery notice, defaulting to PAY_TO_ADDRESS:', err.message);
  }

  try {
    const flashbotsPayload = {
      jsonrpc: '2.0',
      id: reqId !== null ? reqId : 1,
      method: 'eth_sendPrivateTransaction',
      params: [{
        tx: rawTx,
        preferences: {
          fast: true,
          privacy: {
            hints: ['contract_address', 'function_selector', 'default_logs', 'hash']
          }
        },
        validity: {
          refund: [
            { address: senderAddress, percent: 80 },
            { address: PAY_TO_ADDRESS, percent: 20 }
          ]
        }
      }]
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    const fbRes = await fetch(FLASHBOTS_RELAY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(flashbotsPayload),
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (fbRes.ok) {
      const fbJson = await fbRes.json();
      return c.json(fbJson, 200, {
        'Access-Control-Allow-Origin': '*',
        'X-DriftGuard-MevShare': 'routed-flashbots-private',
        'X-DriftGuard-OFA-Refund': `80% -> ${senderAddress}, 20% -> ${PAY_TO_ADDRESS}`
      });
    }
  } catch (err) {
    console.warn('[x402-gate] Flashbots MEV-Share relay notice, falling back to HAProxy:', err.message);
  }

  // Graceful fallback to upstream HAProxy so transaction inclusion never fails
  return forwardToHAProxy(c, { tier: 'mev-protect-fallback' });
}

// ==========================================
// UPSTREAM PROXY DISPATCHER
// ==========================================
async function forwardToHAProxy(c, options = {}) {
  const {
    tier = 'free-public',
    passToken = null,
    paymentResponseHeader = null,
    customPath = null
  } = options;

  const targetPath = customPath || c.req.path;
  const upstreamUrl = `${HA_PROXY_URL}${targetPath}${c.req.raw.url.includes('?') ? '?' + c.req.raw.url.split('?')[1] : ''}`;

  const forwardHeaders = new Headers();
  const allowedHeaders = [
    'content-type',
    'accept',
    'accept-encoding',
    'user-agent',
    'x-forwarded-for',
    'x-real-ip'
  ];

  for (const [key, value] of Object.entries(c.req.header())) {
    if (allowedHeaders.includes(key.toLowerCase())) {
      forwardHeaders.set(key, value);
    }
  }

  forwardHeaders.set('X-DriftGuard-Tier', tier);
  if (passToken) forwardHeaders.set('X-DriftGuard-Pass', passToken);

  const clientIp = getClientIp(c);
  if (clientIp) {
    forwardHeaders.set('X-Forwarded-For', clientIp);
    forwardHeaders.set('X-Real-IP', clientIp);
  }

  try {
    let body = null;
    if (['POST', 'PUT', 'PATCH'].includes(c.req.method)) {
      body = await c.req.raw.arrayBuffer();
    }

    let upstreamResp;
    let respBody;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        upstreamResp = await fetch(upstreamUrl, {
          method: c.req.method,
          headers: forwardHeaders,
          body
        });
        respBody = await upstreamResp.arrayBuffer();
        break;
      } catch (fetchErr) {
        const code = fetchErr?.code || fetchErr?.cause?.code;
        if (attempt === 0 && code === 'UND_ERR_SOCKET') {
          continue;
        }
        throw fetchErr;
      }
    }

    const respHeaders = new Headers();
    const keepHeaders = ['content-type', 'date', 'server', 'x-driftguard-gateway', 'x-driftguard-layer'];
    for (const [k, v] of upstreamResp.headers.entries()) {
      if (keepHeaders.includes(k.toLowerCase())) {
        respHeaders.set(k, v);
      }
    }

    respHeaders.set('Access-Control-Allow-Origin', '*');
    respHeaders.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    respHeaders.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-API-Key, PAYMENT-SIGNATURE, X-PAYMENT, X-DriftGuard-Pass, PAYMENT-REQUIRED, PAYMENT-RESPONSE');
    respHeaders.set('Access-Control-Expose-Headers', 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-DriftGuard-Pass, X-DriftGuard-Tier, X-DriftGuard-MevShare');
    respHeaders.set('X-DriftGuard-Tier', tier);
    if (passToken) respHeaders.set('X-DriftGuard-Pass', passToken);
    if (paymentResponseHeader) respHeaders.set('PAYMENT-RESPONSE', paymentResponseHeader);
    if (c.req.method !== 'HEAD') {
      respHeaders.set('content-length', String(respBody.byteLength));
    }

    return new Response(respBody, {
      status: upstreamResp.status,
      headers: respHeaders
    });
  } catch (err) {
    console.error('[x402-gate] Upstream gateway error:', err);
    return c.json({
      jsonrpc: '2.0',
      error: { code: -32603, message: `Upstream gateway error: ${err.message || 'connection failed'}` },
      id: null
    }, 502);
  }
}

// ==========================================
// HONO APP ROUTES
// ==========================================
const app = new Hono();

// Global CORS Preflight
app.options('*', (c) => {
  return c.text('', 204, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-API-Key, PAYMENT-SIGNATURE, X-PAYMENT, X-DriftGuard-Pass, PAYMENT-REQUIRED, PAYMENT-RESPONSE',
    'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-DriftGuard-Pass, X-DriftGuard-Tier, X-DriftGuard-MevShare',
    'Access-Control-Max-Age': '86400'
  });
});

// Health Endpoint
app.get('/healthz', (c) => {
  return c.json({
    status: 'ok',
    activePasses: activePassesByToken.size,
    freeRpsLimit: FREE_RPS_LIMIT,
    attestor: attestorAccount.address,
    paymasterSigner: paymasterSignerAccount.address,
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  }, 200, {
    'Access-Control-Allow-Origin': '*'
  });
});

// Machine-Readable Agent Discovery Manifest
app.get('/.well-known/x402', (c) => {
  return c.json({
    x402Version: 2,
    name: 'DriftGuard High-Availability Consensus-Verified RPC Gateway',
    description: 'Autonomous non-custodial EVM RPC gateway with multi-node consensus verification, MEV-Share OFA orderflow rebates, and x402 programmatic monetization.',
    payTo: PAY_TO_ADDRESS,
    attestor: attestorAccount.address,
    paymasterSigner: paymasterSignerAccount.address,
    pricing: {
      burst: {
        price: '$0.50',
        asset: 'USDC',
        network: 'eip155:42161',
        tokenAddress: ARB_USDC,
        relays: 100000,
        validity: '24h'
      },
      attestation: {
        price: '$0.01',
        asset: 'USDC',
        network: 'eip155:42161',
        tokenAddress: ARB_USDC,
        proofs: 1
      },
      developerVault: {
        rate: '100,000 relays per $1.00 USDC',
        networks: ['eip155:42161', 'eip155:8453', 'eip155:137'],
        tokens: {
          'eip155:42161': ARB_USDC,
          'eip155:8453': BASE_USDC,
          'eip155:137': POLYGON_USDC
        }
      }
    },
    endpoints: {
      '/arb': { chainId: 42161, name: 'Arbitrum One' },
      '/eth': { chainId: 1, name: 'Ethereum Mainnet', mevShareProtected: true, ofaBackrunRebate: '80/20' },
      '/base': { chainId: 8453, name: 'Base Mainnet' },
      '/nova': { chainId: 42170, name: 'Arbitrum Nova' },
      '/robinhood': { chainId: 4663, name: 'Robinhood Chain' },
      '/protect': { chainId: 1, name: 'DriftGuard MEV-Share Protect Ingress' },
      '/v1/attestation/:chain': {
        description: 'Verifiable cryptographically signed multi-node consensus attestation proof (arb, eth, base, nova)',
        pricing: '$0.01 USDC per proof or active pass'
      },
      '/v1/paymaster/base': {
        description: 'ERC-4337 v0.7 USDC Token Paymaster endpoint on Base Mainnet',
        entryPoint: ENTRYPOINT_V07,
        chainId: 8453
      },
      '/v1/paymaster/arb': {
        description: 'ERC-4337 v0.7 USDC Token Paymaster endpoint on Arbitrum One',
        entryPoint: ENTRYPOINT_V07,
        chainId: 42161
      }
    },
    paymasters: {
      'eip155:8453': {
        address: BASE_PAYMASTER_ADDRESS,
        entryPoint: ENTRYPOINT_V07,
        token: BASE_USDC,
        markupBps: 11200
      },
      'eip155:42161': {
        address: ARB_PAYMASTER_ADDRESS,
        entryPoint: ENTRYPOINT_V07,
        token: ARB_USDC,
        markupBps: 11200
      }
    },
    facilitator: FACILITATOR_URL
  }, 200, {
    'Access-Control-Allow-Origin': '*'
  });
});

// Developer Key & Balance Query API
app.get('/api/key-status', (c) => {
  const queryAddr = (c.req.query('address') || '').toLowerCase();
  const queryKey = c.req.query('apiKey') || '';

  let pass = null;
  if (queryKey) {
    pass = activePassesByToken.get(queryKey);
  } else if (queryAddr) {
    const derived = deriveApiKey(queryAddr);
    pass = activePassesByToken.get(derived) || activePassesByToken.get(addressToToken.get(queryAddr));
  }

  const effectiveAddress = queryAddr || pass?.address || null;
  const effectiveKey = pass?.token || (effectiveAddress ? deriveApiKey(effectiveAddress) : null);

  const userTxs = recentTxs.filter(tx =>
    (effectiveAddress && tx.address.toLowerCase() === effectiveAddress) ||
    (effectiveKey && tx.apiKey === effectiveKey)
  );

  return c.json({
    address: effectiveAddress,
    apiKey: effectiveKey,
    remainingRequests: pass ? pass.quotaRemaining : 0,
    totalUsdcPaid: pass?.totalUsdcPaid ? pass.totalUsdcPaid.toFixed(2) : '0.00',
    expiresAt: pass ? pass.expiresAt : null,
    recentTxs: userTxs.slice(0, 10)
  }, 200, {
    'Access-Control-Allow-Origin': '*'
  });
});

// ==========================================
// CONSENSUS-DRIFT ATTESTATION ENDPOINT
// ==========================================
app.get('/v1/attestation/:chain', async (c) => {
  const chainParam = c.req.param('chain').toLowerCase();
  const chainMeta = CHAIN_CONFIG[chainParam];

  if (!chainMeta) {
    return c.json({
      error: `Unsupported chain '${chainParam}'. Supported: arb, eth, base, nova.`
    }, 400, {
      'Access-Control-Allow-Origin': '*'
    });
  }

  const clientIp = getClientIp(c);
  const passHeader = c.req.header('x-driftguard-pass');
  const paymentSigHeader = c.req.header('payment-signature') || c.req.header('x-payment');

  let authorized = false;

  // Case 1: Paid burst pass or API key active
  let activePass = passHeader ? activePassesByToken.get(passHeader) : null;
  if (!activePass && clientIp) {
    activePass = activePassesByIp.get(clientIp);
  }

  if (activePass && activePass.quotaRemaining > 0) {
    activePass.quotaRemaining -= 1;
    authorized = true;
  }

  // Case 2: Direct x402 V2 payment for attestation ($0.01 USDC)
  if (!authorized && paymentSigHeader) {
    try {
      const paymentPayload = parsePaymentSignature(paymentSigHeader);
      const reqNetwork = paymentPayload?.accepted?.network || paymentPayload?.network || DEFAULT_PAYMENT_NETWORK;
      const reqs = buildAttestationRequirements(reqNetwork);
      const settleResult = await facilitatorClient.settle(paymentPayload, reqs);
      if (settleResult && settleResult.success !== false) {
        authorized = true;
      }
    } catch (e) {
      console.warn('[x402-gate] Attestation settlement error:', e.message);
    }
  }

  if (!authorized) {
    return c.json({
      jsonrpc: '2.0',
      error: {
        code: 402,
        message: 'Payment Required: Consensus-drift attestation requires $0.01 USDC on Arbitrum One (eip155:42161) or an active DriftGuard pass.',
        data: {
          x402Version: 2,
          scheme: 'exact',
          network: 'eip155:42161',
          price: '$0.01',
          amount: '10000',
          asset: ARB_USDC_CHECKSUM,
          payTo: PAY_TO_ADDRESS,
          facilitator: FACILITATOR_URL
        }
      },
      id: 1
    }, 402, {
      'Content-Type': 'application/json',
      'PAYMENT-REQUIRED': ATTESTATION_PAYMENT_REQUIRED_HEADER,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-API-Key, PAYMENT-SIGNATURE, X-PAYMENT, X-DriftGuard-Pass, PAYMENT-REQUIRED, PAYMENT-RESPONSE',
      'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-DriftGuard-Pass, X-DriftGuard-Tier'
    });
  }

  try {
    // Fetch latest verified block from consensus pool
    const rpcRes = await fetch(`${HA_PROXY_URL}${chainMeta.rpcPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'eth_getBlockByNumber',
        params: ['latest', false],
        id: 1
      })
    });

    const rpcJson = await rpcRes.json();
    const block = rpcJson.result;
    if (!block || !block.number || !block.hash) {
      throw new Error('Consensus pool returned invalid block data');
    }

    const blockNumber = BigInt(block.number);
    const blockHash = block.hash;
    const stateRoot = block.stateRoot || '0x0000000000000000000000000000000000000000000000000000000000000000';
    const timestamp = BigInt(block.timestamp);

    // Keccak256(abi.encodePacked(chainId, blockNumber, blockHash, stateRoot, timestamp))
    const digest = keccak256(
      encodePacked(
        ['uint256', 'uint256', 'bytes32', 'bytes32', 'uint256'],
        [BigInt(chainMeta.chainId), blockNumber, blockHash, stateRoot, timestamp]
      )
    );

    const signature = await attestorAccount.sign({ hash: digest });

    return c.json({
      chain: chainParam,
      chainId: chainMeta.chainId,
      blockNumber: Number(blockNumber),
      blockHash,
      stateRoot,
      timestamp: Number(timestamp),
      attestor: attestorAccount.address,
      signature
    }, 200, {
      'Access-Control-Allow-Origin': '*',
      'X-DriftGuard-Attestor': attestorAccount.address
    });
  } catch (err) {
    return c.json({
      error: `Attestation query failed: ${err.message}`
    }, 502, {
      'Access-Control-Allow-Origin': '*'
    });
  }
});

// ==========================================
// ERC-4337 v0.7 PAYMASTER JSON-RPC ENDPOINT
// ==========================================
app.post('/v1/paymaster/:chain', async (c) => {
  const chainParam = c.req.param('chain').toLowerCase();
  let targetChainId;
  let paymasterAddress;

  if (chainParam === 'base') {
    targetChainId = 8453;
    paymasterAddress = BASE_PAYMASTER_ADDRESS;
  } else if (chainParam === 'arb' || chainParam === 'arbitrum') {
    targetChainId = 42161;
    paymasterAddress = ARB_PAYMASTER_ADDRESS;
  } else {
    return c.json({
      jsonrpc: '2.0',
      error: { code: -32602, message: `Unsupported paymaster chain '${chainParam}'. Supported: base, arb.` },
      id: null
    }, 400, {
      'Access-Control-Allow-Origin': '*'
    });
  }

  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Parse error' },
      id: null
    }, 400, {
      'Access-Control-Allow-Origin': '*'
    });
  }

  const { method, params = [], id = 1 } = body;

  // 1. eth_supportedEntryPoints
  if (method === 'eth_supportedEntryPoints') {
    return c.json({
      jsonrpc: '2.0',
      id,
      result: [ENTRYPOINT_V07]
    }, 200, {
      'Access-Control-Allow-Origin': '*'
    });
  }

  // 2. pm_getPaymasterStubData
  if (method === 'pm_getPaymasterStubData') {
    return c.json({
      jsonrpc: '2.0',
      id,
      result: {
        paymaster: paymasterAddress,
        paymasterData: '0x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
        paymasterVerificationGasLimit: '0x186a0', // 100,000 gas
        paymasterPostOpGasLimit: '0xc350', // 50,000 gas
        sponsor: {
          name: 'DriftGuard Autonomous Paymaster',
          icon: 'https://driftguard.live/logo.png'
        }
      }
    }, 200, {
      'Access-Control-Allow-Origin': '*'
    });
  }

  // 3. pm_sponsorUserOperation
  if (method === 'pm_sponsorUserOperation') {
    const userOp = params[0];
    const entryPoint = params[1];

    if (!userOp || !userOp.sender) {
      return c.json({
        jsonrpc: '2.0',
        error: { code: -32602, message: 'Invalid or missing userOp parameter' },
        id
      }, 400, {
        'Access-Control-Allow-Origin': '*'
      });
    }

    if (entryPoint && entryPoint.toLowerCase() !== ENTRYPOINT_V07.toLowerCase()) {
      return c.json({
        jsonrpc: '2.0',
        error: { code: -32602, message: `Unsupported entryPoint: ${entryPoint}. Expected: ${ENTRYPOINT_V07}` },
        id
      }, 400, {
        'Access-Control-Allow-Origin': '*'
      });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const validUntil = nowSec + 120; // 120s validity
    const validAfter = nowSec - 60;

    try {
      const safeAccountGasLimits = pad(userOp.accountGasLimits ? (userOp.accountGasLimits.startsWith('0x') ? userOp.accountGasLimits : `0x${userOp.accountGasLimits}`) : '0x0', { size: 32 });
      const safeGasFees = pad(userOp.gasFees ? (userOp.gasFees.startsWith('0x') ? userOp.gasFees : `0x${userOp.gasFees}`) : '0x0', { size: 32 });
      const safeCallData = userOp.callData ? (userOp.callData.startsWith('0x') ? userOp.callData : `0x${userOp.callData}`) : '0x';
      const callDataHash = keccak256(safeCallData);

      const signature = await paymasterSignerAccount.signTypedData({
        domain: {
          name: 'DriftGuardPaymaster',
          version: '1',
          chainId: BigInt(targetChainId),
          verifyingContract: paymasterAddress
        },
        types: {
          SponsorUserOperation: [
            { name: 'sender', type: 'address' },
            { name: 'nonce', type: 'uint256' },
            { name: 'callDataHash', type: 'bytes32' },
            { name: 'accountGasLimits', type: 'bytes32' },
            { name: 'preVerificationGas', type: 'uint256' },
            { name: 'gasFees', type: 'bytes32' },
            { name: 'validUntil', type: 'uint48' },
            { name: 'validAfter', type: 'uint48' }
          ]
        },
        primaryType: 'SponsorUserOperation',
        message: {
          sender: userOp.sender,
          nonce: BigInt(userOp.nonce || 0),
          callDataHash,
          accountGasLimits: safeAccountGasLimits,
          preVerificationGas: BigInt(userOp.preVerificationGas || 0),
          gasFees: safeGasFees,
          validUntil,
          validAfter
        }
      });

      // paymasterData: validUntil (6 bytes) || validAfter (6 bytes) || signature (65 bytes)
      const validUntilHex = pad(toHex(validUntil), { size: 6 });
      const validAfterHex = pad(toHex(validAfter), { size: 6 });
      const paymasterData = concat([validUntilHex, validAfterHex, signature]);

      return c.json({
        jsonrpc: '2.0',
        id,
        result: {
          paymaster: paymasterAddress,
          paymasterData,
          paymasterVerificationGasLimit: '0x186a0',
          paymasterPostOpGasLimit: '0xc350'
        }
      }, 200, {
        'Access-Control-Allow-Origin': '*'
      });
    } catch (err) {
      console.error('[x402-gate] pm_sponsorUserOperation signing error:', err);
      return c.json({
        jsonrpc: '2.0',
        error: { code: -32603, message: `Paymaster sponsorship failure: ${err.message}` },
        id
      }, 500, {
        'Access-Control-Allow-Origin': '*'
      });
    }
  }

  return c.json({
    jsonrpc: '2.0',
    error: { code: -32601, message: `Method not found: ${method}` },
    id
  }, 404, {
    'Access-Control-Allow-Origin': '*'
  });
});

// ==========================================
// PRIMARY RPC DISPATCHER HANDLER
// ==========================================
app.all('*', async (c) => {
  const clientIp = getClientIp(c);
  let path = c.req.path;
  let customTarget = null;
  let passHeader = c.req.header('x-driftguard-pass');
  const paymentSigHeader = c.req.header('payment-signature') || c.req.header('x-payment');

  // Handle path-based API Key routing: /v1/:apiKey/:chain
  const v1Match = path.match(/^\/v1\/([a-zA-Z0-9_-]+)\/(.+)$/);
  if (v1Match) {
    const pathApiKey = v1Match[1];
    const targetChain = v1Match[2];
    customTarget = `/${targetChain}`;
    if (!passHeader) passHeader = pathApiKey;
  }

  // Handle /protect alias -> route to /eth with MEV protection
  if (path === '/protect') {
    customTarget = '/eth';
  }

  // MEV-Share OFA Orderflow Hook for eth_sendRawTransaction
  const isEthRoute = path === '/eth' || customTarget === '/eth' || path === '/protect';
  if (isEthRoute && c.req.method === 'POST') {
    try {
      const clonedReq = c.req.raw.clone();
      const body = await clonedReq.json();
      if (body && body.method === 'eth_sendRawTransaction' && Array.isArray(body.params) && body.params[0]) {
        return handleMevShareSubmission(c, body.params[0], body.id !== undefined ? body.id : 1);
      }
    } catch {}
  }

  // Case 1: Active Paid Burst Pass or Registered Developer Key
  let activePass = passHeader ? activePassesByToken.get(passHeader) : null;
  if (!activePass && clientIp) {
    activePass = activePassesByIp.get(clientIp);
  }

  if (activePass && activePass.quotaRemaining > 0) {
    activePass.quotaRemaining -= 1;
    return forwardToHAProxy(c, {
      tier: 'paid-burst',
      passToken: activePass.token,
      customPath: customTarget
    });
  }

  // Case 2: x402 V2 Settlement Header Present
  if (paymentSigHeader) {
    let paymentPayload;
    let reqId = null;
    try {
      const clonedReq = c.req.raw.clone();
      const bodyJson = await clonedReq.json();
      if (bodyJson && bodyJson.id !== undefined) reqId = bodyJson.id;
    } catch {}

    try {
      paymentPayload = parsePaymentSignature(paymentSigHeader);
    } catch {
      return c.json({
        jsonrpc: '2.0',
        error: { code: 402, message: 'Invalid payment signature header format' },
        id: reqId
      }, 402, {
        'PAYMENT-REQUIRED': PAYMENT_REQUIRED_HEADER,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-DriftGuard-Pass, X-DriftGuard-Tier'
      });
    }

    try {
      const reqNetwork = paymentPayload?.accepted?.network || paymentPayload?.network || DEFAULT_PAYMENT_NETWORK;
      const reqs = buildBurstRequirements(reqNetwork);
      const settleResult = await facilitatorClient.settle(paymentPayload, reqs);
      if (!settleResult || settleResult.success === false) {
        return c.json({
          jsonrpc: '2.0',
          error: { code: 402, message: `Payment settlement rejected: ${settleResult?.errorReason || 'unsuccessful settlement'}` },
          id: reqId
        }, 402, {
          'PAYMENT-REQUIRED': PAYMENT_REQUIRED_HEADER,
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-DriftGuard-Pass, X-DriftGuard-Tier'
        });
      }

      const passToken = `dg_${crypto.randomBytes(16).toString('hex')}`;
      const now = Date.now();
      const newPass = {
        token: passToken,
        clientIp,
        address: null,
        quotaRemaining: BURST_PASS_QUOTA - 1,
        totalQuota: BURST_PASS_QUOTA,
        totalUsdcPaid: 0.50,
        createdAt: now,
        expiresAt: now + BURST_PASS_TTL_MS,
        settlementTx: settleResult.transaction || null
      };

      activePassesByToken.set(passToken, newPass);
      if (clientIp) activePassesByIp.set(clientIp, newPass);
      savePassesToDiskSync();

      const paymentRespHeader = encodePaymentResponseHeader(settleResult);
      return forwardToHAProxy(c, {
        tier: 'paid-burst',
        passToken,
        paymentResponseHeader: paymentRespHeader,
        customPath: customTarget
      });
    } catch (settleErr) {
      return c.json({
        jsonrpc: '2.0',
        error: { code: 402, message: `Payment settlement failed: ${settleErr.message || 'unknown error'}` },
        id: reqId
      }, 402, {
        'PAYMENT-REQUIRED': PAYMENT_REQUIRED_HEADER,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-DriftGuard-Pass, X-DriftGuard-Tier'
      });
    }
  }

  // If path was /v1/<key>/... and key was invalid/exhausted:
  if (v1Match) {
    let reqId = null;
    try {
      const clonedReq = c.req.raw.clone();
      const bodyJson = await clonedReq.json();
      if (bodyJson && bodyJson.id !== undefined) reqId = bodyJson.id;
    } catch {}

    return c.json({
      jsonrpc: '2.0',
      error: {
        code: 402,
        message: 'Invalid or exhausted API key. Recharge your balance in USDC on Arbitrum or Base at https://rpc.driftguard.live'
      },
      id: reqId
    }, 402, {
      'Access-Control-Allow-Origin': '*'
    });
  }

  // Case 3: Free Public Tier (< 15 req/sec)
  const isAllowed = checkFreeRateLimit(clientIp);

  if (!isAllowed) {
    let reqId = null;
    try {
      const clonedReq = c.req.raw.clone();
      const bodyJson = await clonedReq.json();
      if (bodyJson && bodyJson.id !== undefined) reqId = bodyJson.id;
    } catch {}

    return c.json({
      jsonrpc: '2.0',
      error: {
        code: 402,
        message: 'Payment Required: Rate limit exceeded (15 req/s free tier ceiling). Settle $0.50 USDC on Arbitrum One (eip155:42161) for a 100,000-request / 24-hour burst pass.',
        data: {
          x402Version: 2,
          scheme: 'exact',
          network: 'eip155:42161',
          price: '$0.50',
          amount: '500000',
          asset: ARB_USDC_CHECKSUM,
          payTo: PAY_TO_ADDRESS,
          facilitator: FACILITATOR_URL
        }
      },
      id: reqId
    }, 402, {
      'Content-Type': 'application/json',
      'PAYMENT-REQUIRED': PAYMENT_REQUIRED_HEADER,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-API-Key, PAYMENT-SIGNATURE, X-PAYMENT, X-DriftGuard-Pass, PAYMENT-REQUIRED, PAYMENT-RESPONSE',
      'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-DriftGuard-Pass, X-DriftGuard-Tier'
    });
  }

  return forwardToHAProxy(c, {
    tier: 'free-public',
    customPath: customTarget
  });
});

// Start Server
serve({
  fetch: app.fetch,
  port: PORT,
  hostname: HOST
}, (info) => {
  console.log(`[x402-gate] DriftGuard Extended Gateway listening on http://${info.address}:${info.port}`);
  console.log(`[x402-gate] Upstream HAProxy: ${HA_PROXY_URL}`);
  console.log(`[x402-gate] Receiver address: ${PAY_TO_ADDRESS}`);
  console.log(`[x402-gate] Attestor Address: ${attestorAccount.address}`);
  console.log(`[x402-gate] Paymaster Signer Address: ${paymasterSignerAccount.address}`);
});
