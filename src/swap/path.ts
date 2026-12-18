/**
 * MetricAMM SDK - swap path helpers shared by router and quoter.
 */

import type { Address, Hex, PublicClient } from "viem";
import { getAddress } from "viem";
import { POOL_ABI } from "../constants.js";
import { EMPTY_EXTENSION_DATA } from "../extensions/types.js";

function withExtensionData(extensionData?: Hex): Hex {
  return extensionData ?? EMPTY_EXTENSION_DATA;
}

export function encodeZeroForOneBitMap(zeroForOneDirections: readonly boolean[]): bigint {
  let bitmap = 0n;
  for (let i = 0; i < zeroForOneDirections.length; i++) {
    if (zeroForOneDirections[i]) {
      bitmap |= 1n << BigInt(i);
    }
  }
  return bitmap;
}

type PoolTokens = { token0: Address; token1: Address };

interface PoolTokensEntry {
  read: Promise<PoolTokens>;
  startedAt: number;
  settled: boolean;
}

/** Most pools remembered before the oldest are dropped, across all clients. */
const MAX_CACHED_POOLS = 4096;

/**
 * How long callers keep sharing a read that has not answered. viem's `http`
 * transport times out on its own, but an EIP-1193 `custom` transport (a
 * wallet) has no timeout and can leave a request pending indefinitely; past
 * this age the next caller starts a fresh read instead of waiting on it.
 */
const PENDING_READ_SHARE_MS = 10_000;

/**
 * A pool's token0 and token1 are fixed at deployment, so each pool's tokens are
 * read on-chain once and reused. Quote and route helpers call `resolveSwapPath`
 * on every quote refresh; without the cache every refresh re-read
 * `getImmutables()` on every pool of the path.
 *
 * Keyed by the client's `uid`, which viem keeps across `client.extend(...)`, so
 * the fresh object wagmi's `getPublicClient` returns on each call still hits,
 * plus the client's chain id and the pool. Clients without a `uid` are keyed
 * by object identity. Concurrent callers share one in-flight read; a failed
 * read is forgotten.
 *
 * The key does not ask the transport which chain it is on (that would cost the
 * `eth_chainId` call per quote this cache exists to save). On deployed chains a
 * pool address cannot hold different tokens: the factory's CREATE2 init code
 * includes token0 and token1, and the deployer has the same address on every
 * chain. Wallet-backed (`custom` transport) clients, which follow the wallet
 * across chain switches, are never cached. Call {@link clearPoolTokenCache}
 * when a client can start answering for different state at the same
 * addresses, such as a local chain after a reset or redeploy.
 */
const poolTokensCache = new Map<string, PoolTokensEntry>();
const anonymousClientKeys = new WeakMap<object, string>();
let nextAnonymousClientKey = 0;

function clientKey(publicClient: PublicClient): string {
  const uid = (publicClient as { uid?: unknown }).uid;
  if (typeof uid === "string" && uid.length > 0) return uid;

  let key = anonymousClientKeys.get(publicClient);
  if (!key) {
    nextAnonymousClientKey += 1;
    key = `anonymous:${nextAnonymousClientKey}`;
    anonymousClientKeys.set(publicClient, key);
  }
  return key;
}

/** Timers exist in every runtime the SDK targets, but the SDK compiles without DOM or Node types. */
const timers = globalThis as unknown as {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
};

/**
 * Waits on another caller's in-flight read, but no longer than the rest of its
 * sharing window: a joined caller fails then (and its next call starts a fresh
 * read) rather than waiting forever on a request a wallet never answers. The
 * caller that started the read waits on it as before.
 */
function joinPendingRead(read: Promise<PoolTokens>, remainingMs: number): Promise<PoolTokens> {
  return new Promise<PoolTokens>((resolve, reject) => {
    const timer = timers.setTimeout(() => {
      reject(new Error(`getImmutables() read still pending after ${PENDING_READ_SHARE_MS}ms`));
    }, remainingMs);
    (timer as { unref?: () => void }).unref?.();
    read.then(
      (tokens) => {
        timers.clearTimeout(timer);
        resolve(tokens);
      },
      (error: unknown) => {
        timers.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Forgets every remembered pool token pair; the next path resolution re-reads. */
export function clearPoolTokenCache(): void {
  poolTokensCache.clear();
}

function readPoolTokensUncached(publicClient: PublicClient, pool: Address): Promise<PoolTokens> {
  return (async (): Promise<PoolTokens> => {
    const imm = (await publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "getImmutables",
    })) as PoolTokens;
    return { token0: imm.token0, token1: imm.token1 };
  })();
}

async function readPoolTokens(publicClient: PublicClient, pool: Address): Promise<PoolTokens> {
  // A wallet-backed (`custom`, EIP-1193) client follows the wallet across chain
  // switches while keeping the `chain` it was created with, so nothing in the
  // key would notice the switch: read live, as before the cache existed.
  if ((publicClient as { transport?: { type?: unknown } }).transport?.type === "custom") {
    return readPoolTokensUncached(publicClient, pool);
  }

  const key = `${clientKey(publicClient)}:${publicClient.chain?.id ?? ""}:${getAddress(pool)}`;
  const cached = poolTokensCache.get(key);
  if (cached) {
    if (cached.settled) return cached.read;
    const remainingMs = cached.startedAt + PENDING_READ_SHARE_MS - Date.now();
    if (remainingMs > 0) return joinPendingRead(cached.read, remainingMs);
  }

  const read = readPoolTokensUncached(publicClient, pool);
  const entry: PoolTokensEntry = { read, startedAt: Date.now(), settled: false };

  poolTokensCache.delete(key);
  if (poolTokensCache.size >= MAX_CACHED_POOLS) {
    const oldest = poolTokensCache.keys().next().value;
    if (oldest !== undefined) poolTokensCache.delete(oldest);
  }
  poolTokensCache.set(key, entry);

  read.then(
    () => {
      entry.settled = true;
    },
    () => {
      if (poolTokensCache.get(key) === entry) poolTokensCache.delete(key);
    },
  );

  return read;
}

function zeroForOneFromTokenIn(tokenIn: Address, token0: Address, token1: Address): boolean {
  const normalized = getAddress(tokenIn);
  if (normalized === getAddress(token0)) return true;
  if (normalized === getAddress(token1)) return false;
  throw new Error(`tokenIn ${tokenIn} is not a token in pool (${token0}, ${token1})`);
}

function normalizeExtensionDatas(
  pools: readonly Address[],
  extensionDatas?: readonly Hex[],
): Hex[] {
  if (!extensionDatas) {
    return pools.map(() => EMPTY_EXTENSION_DATA);
  }
  if (extensionDatas.length !== pools.length) {
    throw new Error("extensionDatas length must match pools length");
  }
  return extensionDatas.map((extensionData) => withExtensionData(extensionData));
}

export async function resolveSwapPath(
  publicClient: PublicClient,
  tokenIn: Address,
  tokenOut: Address,
  pools: readonly Address[],
  extensionDatas?: readonly Hex[],
): Promise<{
  tokens: Address[];
  zeroForOnes: boolean[];
  extensionDatas: Hex[];
  zeroForOneBitMap: bigint;
}> {
  if (pools.length === 0) {
    throw new Error("pools must not be empty");
  }

  const normalizedExtensionDatas = normalizeExtensionDatas(pools, extensionDatas);
  const tokens: Address[] = [getAddress(tokenIn)];
  const zeroForOnes: boolean[] = [];
  let currentToken = getAddress(tokenIn);

  for (const pool of pools) {
    const { token0, token1 } = await readPoolTokens(publicClient, pool);
    const zeroForOne = zeroForOneFromTokenIn(currentToken, token0, token1);
    const nextToken = getAddress(zeroForOne ? token1 : token0);
    zeroForOnes.push(zeroForOne);
    tokens.push(nextToken);
    currentToken = nextToken;
  }

  if (currentToken !== getAddress(tokenOut)) {
    throw new Error(`path ends at ${currentToken}, expected ${getAddress(tokenOut)}`);
  }

  return {
    tokens,
    zeroForOnes,
    extensionDatas: normalizedExtensionDatas,
    zeroForOneBitMap: encodeZeroForOneBitMap(zeroForOnes),
  };
}

export async function resolveZeroForOne(
  publicClient: PublicClient,
  pool: Address,
  tokenIn: Address,
  tokenOut: Address,
): Promise<boolean> {
  const { zeroForOnes } = await resolveSwapPath(publicClient, tokenIn, tokenOut, [pool]);
  return zeroForOnes[0]!;
}
