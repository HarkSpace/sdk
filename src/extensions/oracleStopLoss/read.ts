/**
 * On-chain reads for OracleValueStopLossExtension status.
 * Callers supply bid/ask (and an optional pinned block number); pool data is loaded from chain.
 */

import type { Abi, Address, PublicClient } from "viem";
import { MetricOmmPoolAbi } from "../../abis/MetricOmmPool.js";
import { MetricOmmPoolDataProviderAbi } from "../../abis/MetricOmmPoolDataProvider.js";
import { OracleValueStopLossExtensionAbi } from "../../abis/OracleValueStopLossExtension.js";
import { decodeBinStatesBytes32, decodeBinTotalSharesBatch } from "../../utils/poolState.js";
import { evaluateOracleStopLoss, type OracleStopLossEvaluation } from "./evaluate.js";

/**
 * Calldata budget (bytes) for one `aggregate3`, above viem's 1024-byte default.
 *
 * The bin sweep is two packed array reads plus one `highWatermarks`
 * call per bin. Under the default budget a 40-bin pool splits into five
 * separate `eth_call`s — each repaying the Multicall3 overhead and each
 * counting against the RPC provider's request budget, which is what rate
 * limiters meter. That pool needs ~5.5 KB, so this keeps it in one request
 * while still chunking pools with a much wider bin range.
 */
const STOP_LOSS_MULTICALL_BATCH_SIZE = 8192;

export interface OracleStopLossConfig {
  drawdownE6: number;
  decayPerSecondE18: bigint;
  timelock: number;
  initialized: boolean;
}

export interface GetOracleStopLossAnyBinStatusParams {
  publicClient: PublicClient;
  /** OracleValueStopLossExtension address. */
  extension: Address;
  dataProvider: Address;
  pool: Address;
  /** Current oracle bid (Q64.64). */
  bidPriceX64: bigint;
  /** Current oracle ask (Q64.64). */
  askPriceX64: bigint;
  /**
   * Optional block number to pin all status reads to (e.g., the block used to quote
   * `bidPriceX64` / `askPriceX64`). When omitted, resolves the latest block once and pins both
   * multicalls to it.
   */
  blockNumber?: bigint;
}

/**
 * Stop-loss status across every non-empty bin in `[lowestBin, highestBin]`.
 * A swap is blocked only if a bin on its path is breached — use per-bin flags for path-aware checks.
 */
export interface OracleStopLossAnyBinStatus extends OracleStopLossEvaluation {
  config: OracleStopLossConfig;
  bidPriceX64: bigint;
  askPriceX64: bigint;
  /** Block number all on-chain status reads were pinned to. */
  blockNumber: bigint;
  /** Timestamp (seconds) of `blockNumber`, used to compute elapsed watermark decay. */
  blockTimestamp: bigint;
  curBinIdx: number;
  lowestBin: number;
  highestBin: number;
  minimalOperationalLiquidity: bigint;
}

export async function getOracleStopLossConfig(
  publicClient: PublicClient,
  extension: Address,
  pool: Address,
): Promise<OracleStopLossConfig> {
  const result = (await publicClient.readContract({
    address: extension,
    abi: OracleValueStopLossExtensionAbi,
    functionName: "oracleStopLossConfig",
    args: [pool],
  })) as readonly [number, bigint, number, boolean];

  return {
    drawdownE6: Number(result[0]),
    decayPerSecondE18: result[1],
    timelock: Number(result[2]),
    initialized: result[3],
  };
}

/**
 * Read the current (already-decayed) watermarks for a bin.
 * For clearance-time calculations, use `getHighWatermarks` to obtain the stored values and
 * `lastDecayTs` so future decay runs linearly from the stored watermark rather than compounding
 * on the already-decayed base (which overestimates wait time after idle periods).
 */
export async function getCurrentHighWatermarks(
  publicClient: PublicClient,
  extension: Address,
  pool: Address,
  binIdx: number,
): Promise<{ hwm0: bigint; hwm1: bigint }> {
  const result = (await publicClient.readContract({
    address: extension,
    abi: OracleValueStopLossExtensionAbi,
    functionName: "currentHighWatermarks",
    args: [pool, binIdx],
  })) as readonly [bigint, bigint];

  return { hwm0: result[0], hwm1: result[1] };
}

/**
 * Read the stored (undecayed) watermarks and last-write timestamp (`lastDecayTs`, in seconds)
 * for a bin.
 */
export async function getHighWatermarks(
  publicClient: PublicClient,
  extension: Address,
  pool: Address,
  binIdx: number,
): Promise<{ token0: bigint; token1: bigint; lastDecayTs: number }> {
  const result = (await publicClient.readContract({
    address: extension,
    abi: OracleValueStopLossExtensionAbi,
    functionName: "highWatermarks",
    args: [pool, binIdx],
  })) as readonly [bigint, bigint, number | bigint];

  return {
    token0: result[0],
    token1: result[1],
    lastDecayTs: Number(result[2]),
  };
}

function parseConfig(
  result: readonly [number | bigint, number | bigint, number | bigint, boolean],
): OracleStopLossConfig {
  return {
    drawdownE6: Number(result[0]),
    decayPerSecondE18: BigInt(result[1]),
    timelock: Number(result[2]),
    initialized: result[3],
  };
}

function binIndexRange(lowestBin: number, highestBin: number): number[] {
  if (highestBin < lowestBin) {
    throw new Error(`invalid bin range: lowestBin=${lowestBin} highestBin=${highestBin}`);
  }
  return Array.from({ length: highestBin - lowestBin + 1 }, (_, i) => lowestBin + i);
}

type MulticallContract = {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
};

/**
 * Load stop-loss status for every non-empty bin in the pool's configured range.
 * Callers supply `bidPriceX64` / `askPriceX64` (and optionally `blockNumber`).
 *
 * 1. Block lookup: fetch the block via `getBlock` (at `params.blockNumber` if given, else latest)
 *    for its block number and timestamp
 * 2. Multicall: immutables + config + slot0 (to learn `[lowestBin, highestBin]`) at that block
 * 3. Multicall: bin states/shares + stored `highWatermarks` (with `lastDecayTs`) at that block
 *
 * `isAnyBinStopLossBreached` means at least one bin is breached — not that every swap is halted.
 */
export async function getOracleStopLossAnyBinStatus(
  params: GetOracleStopLossAnyBinStatusParams,
): Promise<OracleStopLossAnyBinStatus> {
  const { publicClient, extension, dataProvider, pool, bidPriceX64, askPriceX64, blockNumber } =
    params;

  if (bidPriceX64 <= 0n) throw new Error("bidPriceX64 must be > 0");
  if (askPriceX64 <= 0n) throw new Error("askPriceX64 must be > 0");
  if (bidPriceX64 >= askPriceX64) throw new Error("bidPriceX64 must be < askPriceX64");
  if (blockNumber !== undefined && blockNumber < 0n) throw new Error("blockNumber must be >= 0");

  const block =
    blockNumber !== undefined
      ? await publicClient.getBlock({ blockNumber })
      : await publicClient.getBlock();
  if (block.number === null) {
    throw new Error("cannot pin stop-loss status reads to a pending block without a blockNumber");
  }
  const pinnedBlockNumber = block.number;
  const blockTimestamp = block.timestamp;

  const multicallOpts = {
    batchSize: STOP_LOSS_MULTICALL_BATCH_SIZE,
    blockNumber: pinnedBlockNumber,
    ...(publicClient.chain?.contracts?.multicall3?.address
      ? { multicallAddress: publicClient.chain.contracts.multicall3.address }
      : { deployless: true as const }),
  };

  const bootstrap = await publicClient.multicall({
    allowFailure: false,
    ...multicallOpts,
    contracts: [
      {
        address: pool,
        abi: MetricOmmPoolAbi as Abi,
        functionName: "getImmutables",
      },
      {
        address: extension,
        abi: OracleValueStopLossExtensionAbi as Abi,
        functionName: "oracleStopLossConfig",
        args: [pool],
      },
      {
        address: dataProvider,
        abi: MetricOmmPoolDataProviderAbi as Abi,
        functionName: "slot0",
        args: [pool],
      },
    ] as Parameters<PublicClient["multicall"]>[0]["contracts"],
  });

  const immutables = bootstrap[0] as unknown as {
    minimalOperationalLiquidity: bigint;
    lowestBin: number | bigint;
    highestBin: number | bigint;
  };
  const config = parseConfig(
    bootstrap[1] as unknown as readonly [
      number | bigint,
      number | bigint,
      number | bigint,
      boolean,
    ],
  );
  const slot0 = bootstrap[2] as unknown as readonly [
    number | bigint,
    number | bigint,
    ...unknown[],
  ];

  const lowestBin = Number(immutables.lowestBin);
  const highestBin = Number(immutables.highestBin);
  const binIndices = binIndexRange(lowestBin, highestBin);

  const binContracts: MulticallContract[] = [
    {
      address: dataProvider,
      abi: MetricOmmPoolDataProviderAbi as Abi,
      functionName: "binStates",
      args: [pool, binIndices],
    },
    {
      address: dataProvider,
      abi: MetricOmmPoolDataProviderAbi as Abi,
      functionName: "binTotalShares",
      args: [pool, binIndices],
    },
    ...binIndices.map(
      (binIdx): MulticallContract => ({
        address: extension,
        abi: OracleValueStopLossExtensionAbi as Abi,
        functionName: "highWatermarks",
        args: [pool, binIdx],
      }),
    ),
  ];

  const binResults = await publicClient.multicall({
    allowFailure: false,
    ...multicallOpts,
    contracts: binContracts as Parameters<PublicClient["multicall"]>[0]["contracts"],
  });

  const binStatesPacked = binResults[0] as unknown as readonly `0x${string}`[];
  const binSharesPacked = binResults[1] as unknown as readonly `0x${string}`[];
  const watermarkRows = binResults.slice(2) as unknown as Array<
    readonly [bigint, bigint, number | bigint]
  >;

  const decodedStates = decodeBinStatesBytes32(binStatesPacked);
  const totalShares = decodeBinTotalSharesBatch(binSharesPacked);

  const bins = binIndices.map((binIdx, i) => {
    const state = decodedStates[i]!;
    const hwm = watermarkRows[i]!;
    return {
      binIdx,
      token0BalanceScaled: state.token0BalanceScaled,
      token1BalanceScaled: state.token1BalanceScaled,
      totalShares: totalShares[i] ?? 0n,
      highWatermark0: hwm[0],
      highWatermark1: hwm[1],
      lastDecayTs: Number(hwm[2]),
    };
  });

  const evaluation = evaluateOracleStopLoss({
    bins,
    bidPriceX64,
    askPriceX64,
    drawdownE6: config.drawdownE6,
    decayPerSecondE18: config.decayPerSecondE18,
    minimalOperationalLiquidity: immutables.minimalOperationalLiquidity,
    blockTimestamp,
  });

  return {
    ...evaluation,
    config,
    bidPriceX64,
    askPriceX64,
    blockNumber: pinnedBlockNumber,
    blockTimestamp,
    curBinIdx: Number(slot0[1]),
    lowestBin,
    highestBin,
    minimalOperationalLiquidity: immutables.minimalOperationalLiquidity,
  };
}
