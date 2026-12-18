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

/**
 * Most pools remembered per client before the oldest are dropped, so a
 * long-lived process routing through many pools cannot grow without bound.
 */
const MAX_CACHED_POOLS_PER_CLIENT = 1024;

/**
 * A pool's token0 and token1 are fixed at deployment, so each pool's tokens are
 * read on-chain once per client and reused. Quote and route helpers call
 * `resolveSwapPath` on every quote refresh, and without the cache every refresh
 * re-read `getImmutables()` on every pool of the route.
 *
 * Keyed by the client object rather than by chain id: a local test chain (or a
 * fork) can redeploy a different pool at an address the cache has already seen,
 * and a fresh client for that chain starts with an empty cache. Concurrent
 * callers share one in-flight read; a failed read is not remembered.
 */
const poolTokensByClient = new WeakMap<object, Map<Address, Promise<PoolTokens>>>();

async function readPoolTokens(publicClient: PublicClient, pool: Address): Promise<PoolTokens> {
  let cache = poolTokensByClient.get(publicClient);
  if (!cache) {
    cache = new Map();
    poolTokensByClient.set(publicClient, cache);
  }

  const key = getAddress(pool);
  const cached = cache.get(key);
  if (cached) return cached;

  const read = (async (): Promise<PoolTokens> => {
    const imm = (await publicClient.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "getImmutables",
    })) as PoolTokens;
    return { token0: imm.token0, token1: imm.token1 };
  })();

  if (cache.size >= MAX_CACHED_POOLS_PER_CLIENT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, read);
  read.catch(() => {
    if (cache.get(key) === read) cache.delete(key);
  });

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
