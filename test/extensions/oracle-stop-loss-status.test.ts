import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toHex, type Address, type PublicClient } from "viem";
import * as sdk from "../../src/index.js";
import { encodeBinStateBytes32 } from "../../src/utils/poolState.js";

const Q64 = 2n ** 64n;

describe("oracle stop-loss math", () => {
  it("computeOracleStopLossMetrics matches mid-price equal bid/ask case", () => {
    const t0 = 1000n;
    const t1 = 1000n;
    const shares = 1_000_000n;
    const price = Q64;

    const { metricToken0, metricToken1 } = sdk.computeOracleStopLossMetrics({
      token0BalanceScaled: t0,
      token1BalanceScaled: t1,
      totalShares: shares,
      minimalOperationalLiquidity: 1n,
      bidPriceX64: price,
      askPriceX64: price,
    });

    // t0ps = t1ps = 1000 * 1e18 / 1e6 = 1e15
    assert.equal(metricToken0, 2_000_000_000_000_000n);
    assert.equal(metricToken1, 2_000_000_000_000_000n);
  });

  it("isStopLossMetricBreached uses drawdown floor", () => {
    const hwm = 1_000_000n;
    const drawdownE6 = 50_000; // 5%
    const threshold = sdk.stopLossThreshold(hwm, drawdownE6);
    assert.equal(threshold, 950_000n);
    assert.equal(sdk.isStopLossMetricBreached(949_999n, hwm, drawdownE6), true);
    assert.equal(sdk.isStopLossMetricBreached(950_000n, hwm, drawdownE6), false);
    assert.equal(sdk.isStopLossMetricBreached(0n, hwm, 0), false);
  });

  it("secondsUntilStopLossClears returns 0 when clear and null when no decay", () => {
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 950_000n,
        hwm: 1_000_000n,
        drawdownE6: 50_000,
        decayPerSecondE18: 0n,
      }),
      0n,
    );
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 900_000n,
        hwm: 1_000_000n,
        drawdownE6: 50_000,
        decayPerSecondE18: 0n,
      }),
      null,
    );
  });

  it("secondsUntilStopLossClears finds dt that clears via decay", () => {
    const seconds = sdk.secondsUntilStopLossClears({
      metric: 900_000n,
      hwm: 1_000_000n,
      drawdownE6: 50_000,
      decayPerSecondE18: 10_000_000_000_000_000n, // 1% per second
    });
    assert.ok(seconds !== null && seconds > 0n);

    const decayed = sdk.decayedHighWatermark(1_000_000n, 10_000_000_000_000_000n, seconds!);
    assert.equal(sdk.isStopLossMetricBreached(900_000n, decayed, 50_000), false);
    if (seconds! > 0n) {
      const before = sdk.decayedHighWatermark(1_000_000n, 10_000_000_000_000_000n, seconds! - 1n);
      assert.equal(sdk.isStopLossMetricBreached(900_000n, before, 50_000), true);
    }
  });

  it("evaluateOracleStopLoss lists breached bins and resume times", () => {
    const result = sdk.evaluateOracleStopLoss({
      bins: [
        {
          binIdx: 0,
          token0BalanceScaled: 1000n,
          token1BalanceScaled: 1000n,
          totalShares: 1_000_000n,
          highWatermark0: 10_000_000_000_000_000n,
          highWatermark1: 10_000_000_000_000_000n,
        },
        {
          binIdx: 1,
          token0BalanceScaled: 0n,
          token1BalanceScaled: 0n,
          totalShares: 0n,
          highWatermark0: 0n,
          highWatermark1: 0n,
        },
      ],
      bidPriceX64: Q64,
      askPriceX64: Q64,
      drawdownE6: 50_000,
      decayPerSecondE18: 10_000_000_000_000_000n,
      minimalOperationalLiquidity: 1n,
    });

    // metrics = 2e15; thresholds = 9.5e15 → both breached
    assert.equal(result.enabled, true);
    assert.equal(result.bins.length, 1);
    assert.equal(result.isAnyBinStopLossBreached, true);
    assert.equal(result.breachedBins.length, 1);
    assert.equal(result.breachedBins[0]!.binIdx, 0);
    assert.equal(result.breachedBins[0]!.blocksZeroForOne, true);
    assert.equal(result.breachedBins[0]!.blocksOneForZero, true);
    assert.ok(result.secondsUntilZeroForOneResumes !== null);
    assert.ok(result.secondsUntilZeroForOneResumes! > 0n);
  });

  it("secondsUntilStopLossClears decays linearly from stored watermark over elapsedSeconds", () => {
    // 1e18 stored, 1%/s linear decay -> 50% decayed after 50s (0.5e18 current, 0.475e18 floor).
    // Metric 0.19e18 clears when (1 - 0.01 * total) * 0.95 <= 0.19 -> total = 80s -> 30s left.
    // Re-decaying the 0.5e18 current watermark instead would overestimate 60s.
    const hwm = 1_000_000_000_000_000_000n;
    const rate = 10_000_000_000_000_000n;
    const drawdownE6 = 50_000;
    const metric = 190_000_000_000_000_000n;
    const elapsedSeconds = 50n;

    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric,
        hwm,
        drawdownE6,
        decayPerSecondE18: rate,
        elapsedSeconds,
      }),
      30n,
    );
    const currentHwm = sdk.decayedHighWatermark(hwm, rate, elapsedSeconds);
    assert.equal(currentHwm, 500_000_000_000_000_000n);
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric,
        hwm: currentHwm,
        drawdownE6,
        decayPerSecondE18: rate,
      }),
      60n,
    );
  });

  it("secondsUntilStopLossClears matches 12-hour idle case at ~5%/day without double-decay", () => {
    // 1e18 stored, rate = 578_703_703_704 (~5%/day), 5% drawdown, 12h (43_200s) elapsed.
    // At total = 89_837s (46_637s remaining): floor(948_010_995_370_343_752 * 0.95) = 900_610_445_601_826_564.
    const hwm = 1_000_000_000_000_000_000n;
    const rate = 578_703_703_704n;
    const drawdownE6 = 50_000;
    const elapsedSeconds = 43_200n;
    const metric = 900_610_445_601_826_564n;

    const remaining = sdk.secondsUntilStopLossClears({
      metric,
      hwm,
      drawdownE6,
      decayPerSecondE18: rate,
      elapsedSeconds,
    });
    assert.equal(remaining, 46_637n);
    assert.equal(
      sdk.isStopLossMetricBreached(
        metric,
        sdk.decayedHighWatermark(hwm, rate, elapsedSeconds + 46_636n),
        drawdownE6,
      ),
      true,
    );
    assert.equal(
      sdk.isStopLossMetricBreached(
        metric,
        sdk.decayedHighWatermark(hwm, rate, elapsedSeconds + 46_637n),
        drawdownE6,
      ),
      false,
    );
  });

  it("secondsUntilStopLossClears handles threshold boundaries, rounding, and disabled/full decay", () => {
    // Exact current threshold clears immediately; 1 below clears after 1s.
    const hwm = 1_000_000n;
    const rate = 10_000_000_000_000_000n;
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 475_000n,
        hwm,
        drawdownE6: 50_000,
        decayPerSecondE18: rate,
        elapsedSeconds: 50n,
      }),
      0n,
    );
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 474_999n,
        hwm,
        drawdownE6: 50_000,
        decayPerSecondE18: rate,
        elapsedSeconds: 50n,
      }),
      1n,
    );

    // Near-full and past-full decay with non-dividing rate (ceil(1e18 / rate) = 4, factor(3) = 1e18 - 1).
    // For hwm = 1e18 + 1: decayed(3) = 2, floor(2 * 0.9) = 1 > 0 -> 1s left at elapsed = 3, 0s at elapsed >= 4.
    const thirdRate = 333_333_333_333_333_333n;
    const largeHwm = 1_000_000_000_000_000_001n;
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 0n,
        hwm: largeHwm,
        drawdownE6: 100_000,
        decayPerSecondE18: thirdRate,
        elapsedSeconds: 3n,
      }),
      1n,
    );
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 0n,
        hwm: largeHwm,
        drawdownE6: 100_000,
        decayPerSecondE18: thirdRate,
        elapsedSeconds: 4n,
      }),
      0n,
    );
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 0n,
        hwm: largeHwm,
        drawdownE6: 100_000,
        decayPerSecondE18: thirdRate,
        elapsedSeconds: 1_000_000n,
      }),
      0n,
    );
    // Floor rounding on threshold clears at total = 3 when hwm = 1e18 (decayed(3) = 1, floor(0.9) = 0).
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 0n,
        hwm: 1_000_000_000_000_000_000n,
        drawdownE6: 100_000,
        decayPerSecondE18: thirdRate,
        elapsedSeconds: 0n,
      }),
      3n,
    );

    // Zero decay with idle time, disabled drawdown, and 100% drawdown.
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 100n,
        hwm,
        drawdownE6: 50_000,
        decayPerSecondE18: 0n,
        elapsedSeconds: 50n,
      }),
      null,
    );
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 0n,
        hwm,
        drawdownE6: 0,
        decayPerSecondE18: 0n,
        elapsedSeconds: 50n,
      }),
      0n,
    );
    assert.equal(
      sdk.secondsUntilStopLossClears({
        metric: 0n,
        hwm,
        drawdownE6: 1_000_000,
        decayPerSecondE18: 0n,
        elapsedSeconds: 50n,
      }),
      0n,
    );
  });

  it("rejects negative math inputs and out-of-range drawdownE6", () => {
    assert.throws(() => sdk.decayedHighWatermark(-1n, 1n, 1n), /hwm must be >= 0/);
    assert.throws(() => sdk.decayedHighWatermark(1n, -1n, 1n), /decayPerSecondE18 must be >= 0/);
    assert.throws(() => sdk.decayedHighWatermark(1n, 1n, -1n), /dtSeconds must be >= 0/);
    assert.throws(
      () =>
        sdk.secondsUntilStopLossClears({
          metric: -1n,
          hwm: 10n,
          drawdownE6: 1,
          decayPerSecondE18: 1n,
        }),
      /metric must be >= 0/,
    );
    assert.throws(
      () =>
        sdk.secondsUntilStopLossClears({
          metric: 1n,
          hwm: -1n,
          drawdownE6: 1,
          decayPerSecondE18: 1n,
        }),
      /hwm must be >= 0/,
    );
    assert.throws(
      () =>
        sdk.secondsUntilStopLossClears({
          metric: 1n,
          hwm: 10n,
          drawdownE6: 1_000_001,
          decayPerSecondE18: 1n,
        }),
      /drawdownE6 must be between 0 and 1000000/,
    );
    assert.throws(
      () =>
        sdk.secondsUntilStopLossClears({
          metric: 1n,
          hwm: 10n,
          drawdownE6: 1,
          decayPerSecondE18: 1n,
          elapsedSeconds: -1n,
        }),
      /elapsedSeconds must be >= 0/,
    );
    assert.throws(() =>
      sdk.secondsUntilStopLossClears({
        metric: 1n,
        hwm: 10n,
        drawdownE6: 1,
        decayPerSecondE18: 1n,
        elapsedSeconds: null as any,
      }),
    );
  });

  it("evaluateOracleStopLoss aggregates per-bin lastDecayTs across directions and handles disabled drawdown", () => {
    // t0 = 95, t1 = 95, shares = 1_000, bid = ask = Q64 -> metricToken0 = metricToken1 = 0.19e18.
    const rate = 10_000_000_000_000_000n; // 1%/s
    const result = sdk.evaluateOracleStopLoss({
      bins: [
        {
          binIdx: 0,
          token0BalanceScaled: 95n,
          token1BalanceScaled: 95n,
          totalShares: 1_000n,
          // Stored 1e18 idle for 50s -> 0.5e18 current, 30s left on zeroForOne; token1 untouched.
          highWatermark0: 1_000_000_000_000_000_000n,
          highWatermark1: 0n,
          lastDecayTs: 1_050,
        },
        {
          binIdx: 1,
          token0BalanceScaled: 95n,
          token1BalanceScaled: 95n,
          totalShares: 1_000n,
          // Stored 0.5e18 idle for 10s -> 0.45e18 current; clears when (1 - 0.01*t)*0.5*0.95 <= 0.19 -> t = 60 -> 50s left.
          highWatermark0: 500_000_000_000_000_000n,
          // Stored 1e18 idle for 10s -> t = 80 -> 70s left on oneForZero.
          highWatermark1: 1_000_000_000_000_000_000n,
          lastDecayTs: 1_090,
        },
        {
          binIdx: 2,
          token0BalanceScaled: 95n,
          token1BalanceScaled: 95n,
          totalShares: 1_000n,
          // Untouched bin with lastDecayTs = 0 stays clear.
          highWatermark0: 0n,
          highWatermark1: 0n,
          lastDecayTs: 0,
        },
      ],
      bidPriceX64: Q64,
      askPriceX64: Q64,
      drawdownE6: 50_000,
      decayPerSecondE18: rate,
      minimalOperationalLiquidity: 1n,
      blockTimestamp: 1_100n,
    });

    assert.equal(result.bins[0]!.highWatermark0, 500_000_000_000_000_000n);
    assert.equal(result.bins[0]!.threshold0, 475_000_000_000_000_000n);
    assert.equal(result.bins[0]!.secondsUntilZeroForOneResumes, 30n);
    assert.equal(result.bins[0]!.blocksOneForZero, false);
    assert.equal(result.bins[0]!.secondsUntilOneForZeroResumes, 0n);

    assert.equal(result.bins[1]!.highWatermark0, 450_000_000_000_000_000n);
    assert.equal(result.bins[1]!.secondsUntilZeroForOneResumes, 50n);
    assert.equal(result.bins[1]!.highWatermark1, 900_000_000_000_000_000n);
    assert.equal(result.bins[1]!.secondsUntilOneForZeroResumes, 70n);

    assert.equal(result.bins[2]!.blocksZeroForOne, false);
    assert.equal(result.bins[2]!.blocksOneForZero, false);

    assert.equal(result.secondsUntilZeroForOneResumes, 50n);
    assert.equal(result.secondsUntilOneForZeroResumes, 70n);

    // Zero decay propagates null only for the breached direction.
    const noDecay = sdk.evaluateOracleStopLoss({
      bins: [
        {
          binIdx: 0,
          token0BalanceScaled: 95n,
          token1BalanceScaled: 95n,
          totalShares: 1_000n,
          highWatermark0: 1_000_000_000_000_000_000n,
          highWatermark1: 0n,
          lastDecayTs: 0,
        },
      ],
      bidPriceX64: Q64,
      askPriceX64: Q64,
      drawdownE6: 50_000,
      decayPerSecondE18: 0n,
      minimalOperationalLiquidity: 1n,
      blockTimestamp: 0n,
    });
    assert.equal(noDecay.secondsUntilZeroForOneResumes, null);
    assert.equal(noDecay.secondsUntilOneForZeroResumes, 0n);

    // Disabled drawdown still exposes decayed current watermarks matching currentHighWatermarks.
    const disabled = sdk.evaluateOracleStopLoss({
      bins: [
        {
          binIdx: 0,
          token0BalanceScaled: 95n,
          token1BalanceScaled: 95n,
          totalShares: 1_000n,
          highWatermark0: 1_000_000_000_000_000_000n,
          highWatermark1: 1_000_000_000_000_000_000n,
          lastDecayTs: 1_000,
        },
      ],
      bidPriceX64: Q64,
      askPriceX64: Q64,
      drawdownE6: 0,
      decayPerSecondE18: rate,
      minimalOperationalLiquidity: 1n,
      blockTimestamp: 1_050n,
    });
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.bins[0]!.highWatermark0, 500_000_000_000_000_000n);
    assert.equal(disabled.bins[0]!.highWatermark1, 500_000_000_000_000_000n);
    assert.equal(disabled.secondsUntilZeroForOneResumes, 0n);
  });

  it("evaluateOracleStopLoss rejects mismatched, reversed, or negative timestamps", () => {
    const baseBin = {
      binIdx: 3,
      token0BalanceScaled: 100n,
      token1BalanceScaled: 100n,
      totalShares: 1_000n,
      highWatermark0: 1_000_000_000_000_000_000n,
      highWatermark1: 1_000_000_000_000_000_000n,
    };
    const common = {
      bidPriceX64: Q64,
      askPriceX64: Q64,
      drawdownE6: 50_000,
      decayPerSecondE18: 1n,
      minimalOperationalLiquidity: 1n,
    };

    assert.throws(
      () => sdk.evaluateOracleStopLoss({ ...common, bins: [{ ...baseBin, lastDecayTs: 10 }] }),
      /blockTimestamp is required when bin 3 provides lastDecayTs/,
    );
    assert.throws(
      () => sdk.evaluateOracleStopLoss({ ...common, bins: [baseBin], blockTimestamp: 100n }),
      /bin 3 lastDecayTs is required when blockTimestamp is provided/,
    );
    assert.throws(
      () =>
        sdk.evaluateOracleStopLoss({
          ...common,
          bins: [{ ...baseBin, lastDecayTs: 200 }],
          blockTimestamp: 100n,
        }),
      /blockTimestamp \(100\) must be >= bin 3 lastDecayTs \(200\)/,
    );
    assert.throws(
      () =>
        sdk.evaluateOracleStopLoss({
          ...common,
          bins: [{ ...baseBin, lastDecayTs: -1 }],
          blockTimestamp: 100n,
        }),
      /bin 3 lastDecayTs must be >= 0/,
    );
    assert.throws(
      () =>
        sdk.evaluateOracleStopLoss({
          ...common,
          bins: [{ ...baseBin, lastDecayTs: 0 }],
          blockTimestamp: -1n,
        }),
      /blockTimestamp must be >= 0/,
    );
    assert.throws(
      () => sdk.evaluateOracleStopLoss({ ...common, drawdownE6: -1, bins: [baseBin] }),
      /drawdownE6 must be between 0 and 1000000/,
    );
    assert.throws(
      () => sdk.evaluateOracleStopLoss({ ...common, drawdownE6: 1_000_001, bins: [] }),
      /drawdownE6 must be between 0 and 1000000/,
    );
    assert.throws(() =>
      sdk.evaluateOracleStopLoss({
        ...common,
        drawdownE6: Number.NaN,
        bins: [baseBin],
      }),
    );
    assert.throws(() =>
      sdk.evaluateOracleStopLoss({
        ...common,
        drawdownE6: 1.5,
        bins: [{ ...baseBin, totalShares: 0n }],
      }),
    );
    assert.throws(
      () => sdk.evaluateOracleStopLoss({ ...common, decayPerSecondE18: -1n, bins: [] }),
      /decayPerSecondE18 must be >= 0/,
    );
  });
});

describe("oracle stop-loss reads", () => {
  const pool = "0x0000000000000000000000000000000000000001" as Address;
  const extension = "0x0000000000000000000000000000000000000002" as Address;
  const dataProvider = "0x0000000000000000000000000000000000000003" as Address;

  function makeStubClient(block: { number: bigint | null; timestamp: bigint }) {
    const getBlockCalls: unknown[] = [];
    const multicallCalls: Array<{
      blockNumber?: bigint;
      contracts: Array<{ functionName: string; args?: readonly unknown[] }>;
    }> = [];
    const packedState = encodeBinStateBytes32({
      token0BalanceScaled: 95n,
      token1BalanceScaled: 95n,
      lengthE6: 10_000,
      addFeeBuyE6: 0,
      addFeeSellE6: 0,
    });
    const packedShares = toHex(1_000n, { size: 32 });

    const client = {
      getBlock: async (args?: unknown) => {
        getBlockCalls.push(args);
        return block;
      },
      multicall: async (args: {
        blockNumber?: bigint;
        contracts: Array<{ functionName: string; args?: readonly unknown[] }>;
      }) => {
        multicallCalls.push(args);
        if (multicallCalls.length === 1) {
          return [
            { minimalOperationalLiquidity: 1n, lowestBin: 0, highestBin: 0 },
            [50_000, 10_000_000_000_000_000n, 0, true],
            [0, 0],
          ];
        }
        return [[packedState], [packedShares], [1_000_000_000_000_000_000n, 0n, 1_050]];
      },
      readContract: async (args: { functionName: string; args: readonly unknown[] }) => {
        assert.equal(args.functionName, "highWatermarks");
        return [123n, 456n, 789] as const;
      },
    } as unknown as PublicClient;

    return { client, getBlockCalls, multicallCalls };
  }

  it("pins both multicalls to one resolved block and queries highWatermarks", async () => {
    const { client, getBlockCalls, multicallCalls } = makeStubClient({
      number: 42n,
      timestamp: 1_100n,
    });

    const status = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: client,
      extension,
      dataProvider,
      pool,
      bidPriceX64: Q64 - 1n,
      askPriceX64: Q64 + 1n,
    });

    assert.equal(getBlockCalls.length, 1);
    assert.equal(getBlockCalls[0], undefined);
    assert.equal(multicallCalls.length, 2);
    assert.equal(multicallCalls[0]!.blockNumber, 42n);
    assert.equal(multicallCalls[1]!.blockNumber, 42n);
    assert.deepEqual(
      multicallCalls[1]!.contracts.map((c) => c.functionName),
      ["binStates", "binTotalShares", "highWatermarks"],
    );
    assert.equal(status.blockNumber, 42n);
    assert.equal(status.blockTimestamp, 1_100n);
    assert.equal(status.bins[0]!.highWatermark0, 500_000_000_000_000_000n);
    assert.equal(status.secondsUntilZeroForOneResumes, 30n);
    assert.equal(status.secondsUntilOneForZeroResumes, 0n);
  });

  it("forwards explicit blockNumber and rejects negative or pending blocks", async () => {
    const { client, getBlockCalls, multicallCalls } = makeStubClient({
      number: 99n,
      timestamp: 1_100n,
    });
    const status = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: client,
      extension,
      dataProvider,
      pool,
      bidPriceX64: Q64 - 1n,
      askPriceX64: Q64 + 1n,
      blockNumber: 99n,
    });
    assert.deepEqual(getBlockCalls, [{ blockNumber: 99n }]);
    assert.equal(multicallCalls[0]!.blockNumber, 99n);
    assert.equal(multicallCalls[1]!.blockNumber, 99n);
    assert.equal(status.blockNumber, 99n);

    await assert.rejects(
      () =>
        sdk.getOracleStopLossAnyBinStatus({
          publicClient: client,
          extension,
          dataProvider,
          pool,
          bidPriceX64: Q64 - 1n,
          askPriceX64: Q64 + 1n,
          blockNumber: -1n,
        }),
      /blockNumber must be >= 0/,
    );

    const pending = makeStubClient({ number: null, timestamp: 1_100n });
    await assert.rejects(
      () =>
        sdk.getOracleStopLossAnyBinStatus({
          publicClient: pending.client,
          extension,
          dataProvider,
          pool,
          bidPriceX64: Q64 - 1n,
          askPriceX64: Q64 + 1n,
        }),
      /pending block/,
    );
  });

  it("getHighWatermarks reads stored watermarks and lastDecayTs", async () => {
    const { client } = makeStubClient({ number: 1n, timestamp: 1_000n });
    assert.deepEqual(await sdk.getHighWatermarks(client, extension, pool, 0), {
      token0: 123n,
      token1: 456n,
      lastDecayTs: 789,
    });
  });
});

// Reference table from metric-core docs/POOL_CONFIGURATION_AND_MANAGEMENT.md §2.5.
function assertCloseTo(actual: bigint, expected: number, relTolerance = 1e-3) {
  const diff =
    actual > BigInt(Math.round(expected))
      ? actual - BigInt(Math.round(expected))
      : BigInt(Math.round(expected)) - actual;
  assert.ok(
    Number(diff) / expected < relTolerance,
    `expected ${actual} to be within ${relTolerance * 100}% of ${expected}`,
  );
}

describe("recommendedInitialScaledAmounts", () => {
  it("matches the stable/stable row (pi0 = 1)", () => {
    const { initialScaledAmount0PerE18Shares, initialScaledAmount1PerE18Shares } =
      sdk.recommendedInitialScaledAmounts(1);
    assertCloseTo(initialScaledAmount0PerE18Shares, 4.504e18);
    assertCloseTo(initialScaledAmount1PerE18Shares, 4.504e18);
  });

  it("matches the USDC/WETH row (pi0 = 1/3000)", () => {
    const { initialScaledAmount0PerE18Shares, initialScaledAmount1PerE18Shares } =
      sdk.recommendedInitialScaledAmounts(1 / 3000);
    assertCloseTo(initialScaledAmount0PerE18Shares, 2.4667e20);
    assertCloseTo(initialScaledAmount1PerE18Shares, 8.2224e16);
  });

  it("matches the WBTC/USDC row (pi0 = 1e5)", () => {
    const { initialScaledAmount0PerE18Shares, initialScaledAmount1PerE18Shares } =
      sdk.recommendedInitialScaledAmounts(1e5);
    assertCloseTo(initialScaledAmount0PerE18Shares, 1.4242e16);
    assertCloseTo(initialScaledAmount1PerE18Shares, 1.4242e21);
  });

  it("keeps sqrt(P̂0 · P̂1) ≈ 4.5036e18 regardless of price", () => {
    for (const price of [1, 1 / 3000, 1e5, 42, 0.0007]) {
      const { initialScaledAmount0PerE18Shares, initialScaledAmount1PerE18Shares } =
        sdk.recommendedInitialScaledAmounts(price);
      const product =
        Number(initialScaledAmount0PerE18Shares) * Number(initialScaledAmount1PerE18Shares);
      assertCloseTo(BigInt(Math.round(Math.sqrt(product))), 4.5036e18, 1e-2);
    }
  });

  it("rejects a non-positive price", () => {
    assert.throws(() => sdk.recommendedInitialScaledAmounts(0));
    assert.throws(() => sdk.recommendedInitialScaledAmounts(-1));
  });

  it("rejects extreme finite prices that would floor an amount to 0 or overflow uint128", () => {
    // ~2.03e37: initialScaledAmount0PerE18Shares floors to 0 (factory rejects 0 amounts).
    assert.throws(
      () => sdk.recommendedInitialScaledAmounts(2.03e37),
      /out-of-range initial scaled amount/,
    );
    // 1e40: initialScaledAmount1PerE18Shares exceeds uint128.max (factory rejects >= uint128.max).
    assert.throws(
      () => sdk.recommendedInitialScaledAmounts(1e40),
      /out-of-range initial scaled amount/,
    );
  });
});
