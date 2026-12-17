/**
 * OracleValueStopLossExtension E2E on a Hardhat local chain.
 *
 * 1) Create pool with stop-loss on afterSwap, add liquidity, do normal trading.
 * 2) Value-leak path: high-fee round-trips drain LP value/share → stop-loss freezes swaps.
 * 3) Price-crash path: oracle mid drops hard → large oneForZero trade is blocked.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { parseUnits, type Address } from "viem";
import * as sdk from "../../src/index.js";
import { addLiquidityToPool, STOP_LOSS_LIQUIDITY_DELTAS } from "../shared/poolLiquidity.js";
import { executeExactInputSingle } from "../shared/swapTestHelpers.js";
import {
  approveTokensForLiquidityAdder,
  approveTokensForSimpleRouter,
  buildExactInputSingleTestParams,
  createPoolViaFactory,
  deployMetricTestEnv,
  setOracleMid,
  testBidAskPriceQ64,
  type MetricTestEnv,
} from "../shared/testEnv.js";

const DRAWDOWN_E6 = 50_000; // 5%
const DEADLINE = () => BigInt(Math.floor(Date.now() / 1000) + 3600);

async function expectSwapSuccess(
  env: MetricTestEnv,
  wallet: any,
  pool: Address,
  params: { zeroForOne: boolean; amountIn: bigint; deadline?: bigint },
): Promise<void> {
  await executeExactInputSingle(
    env,
    wallet,
    buildExactInputSingleTestParams(env, pool, {
      recipient: wallet.account.address,
      zeroForOne: params.zeroForOne,
      amountIn: params.amountIn,
      deadline: params.deadline ?? DEADLINE(),
    }),
  );
}

async function expectSwapRevertsStopLoss(
  env: MetricTestEnv,
  wallet: any,
  pool: Address,
  params: { zeroForOne: boolean; amountIn: bigint },
): Promise<void> {
  await assert.rejects(
    async () => {
      await expectSwapSuccess(env, wallet, pool, params);
    },
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      return /OracleStopLossTriggered|execution reverted/i.test(message);
    },
  );
}

describe("OracleValueStopLossExtension E2E", async () => {
  const { viem, networkHelpers } = (await network.connect("hardhat")) as any;
  const [deployer, trader] = await viem.getWalletClients();

  async function setupPool(options?: {
    drawdownE6?: number;
    decayPerSecondE18?: bigint;
    binLengthE6?: number;
    binFeeE6?: number;
    protocolSpreadFeeE6?: number;
    adminSpreadFeeE6?: number;
  }): Promise<{
    env: MetricTestEnv;
    pool: Address;
    stopLoss: Address;
  }> {
    const env = await deployMetricTestEnv(viem, deployer);
    const stopLoss = await viem.deployContract("OracleValueStopLossExtension", [
      env.factory.address,
    ]);

    const pool = await createPoolViaFactory(env, deployer, {
      adminSpreadFeeE6: options?.adminSpreadFeeE6 ?? 5_000,
      protocolSpreadFeeE6: options?.protocolSpreadFeeE6 ?? 0,
      adminNotionalFeeE8: 0,
      nonNegativeBins: sdk.createUniformBins(
        10,
        options?.binLengthE6 ?? 10_000,
        options?.binFeeE6 ?? 0,
        options?.binFeeE6 ?? 0,
      ),
      negativeBins: sdk.createUniformBins(
        10,
        options?.binLengthE6 ?? 10_000,
        options?.binFeeE6 ?? 0,
        options?.binFeeE6 ?? 0,
      ),
      extensions: [stopLoss.address],
      extensionOrders: sdk.buildExtensionOrders({ afterSwap: [1] }),
      extensionInitData: [
        sdk.encodeOracleStopLossInitData({
          drawdownE6: options?.drawdownE6 ?? DRAWDOWN_E6,
          decayPerSecondE18: options?.decayPerSecondE18 ?? 0n,
          timelockSeconds: 0,
        }),
      ],
    });

    const max0 = parseUnits("1000000", 18);
    const max1 = parseUnits("1000000", 6);
    await approveTokensForLiquidityAdder(env, deployer, max0, max1);
    await approveTokensForSimpleRouter(env, deployer, max0, max1);
    await addLiquidityToPool(env, deployer, pool, 1n, STOP_LOSS_LIQUIDITY_DELTAS);

    await env.token0.write.mint([trader.account.address, parseUnits("100000", 18)], {
      account: deployer.account,
    });
    await env.token1.write.mint([trader.account.address, parseUnits("100000", 6)], {
      account: deployer.account,
    });
    await env.token0.write.approve([env.simpleRouter.address, max0], {
      account: trader.account,
    });
    await env.token1.write.approve([env.simpleRouter.address, max1], {
      account: trader.account,
    });

    return { env, pool, stopLoss: stopLoss.address };
  }

  it("allows normal trading after stop-loss pool setup", async () => {
    const { env, pool, stopLoss } = await setupPool();

    const config = await sdk.getOracleStopLossConfig(env.publicClient, stopLoss, pool);
    assert.equal(config.initialized, true);
    assert.equal(config.drawdownE6, DRAWDOWN_E6);

    // First touch establishes high watermarks; subsequent small fair swaps succeed.
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: false,
      amountIn: parseUnits("1", 6),
    });
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: true,
      amountIn: parseUnits("1", 18),
    });
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: false,
      amountIn: parseUnits("2", 6),
    });

    const [bid, ask] = testBidAskPriceQ64(1);
    const status = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: env.publicClient,
      extension: stopLoss,
      dataProvider: env.dataProvider.address,
      pool,
      bidPriceX64: bid,
      askPriceX64: ask,
    });
    assert.equal(status.enabled, true);
    assert.equal(status.isAnyBinStopLossBreached, false);
  });

  it("freezes the pool after continuous value-losing round trips", async () => {
    // At a fixed oracle mid, fat spread fees + tight drawdown make repeated
    // round-trips erode value/share until watermarks are breached and swaps freeze.
    const { env, pool, stopLoss } = await setupPool({
      drawdownE6: 1, // 0.0001%
      binLengthE6: 100_000,
      binFeeE6: 200_000, // 20%
      protocolSpreadFeeE6: 500_000,
      adminSpreadFeeE6: 500_000, // divert the full fee from LP bins
    });

    await setOracleMid(env, 1);
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: false,
      amountIn: parseUnits("1", 6),
    });

    const [bid0, ask0] = testBidAskPriceQ64(1);
    assert.equal(
      (
        await sdk.getOracleStopLossAnyBinStatus({
          publicClient: env.publicClient,
          extension: stopLoss,
          dataProvider: env.dataProvider.address,
          pool,
          bidPriceX64: bid0,
          askPriceX64: ask0,
        })
      ).isAnyBinStopLossBreached,
      false,
    );

    let breached = false;
    for (let i = 0; i < 60; i++) {
      try {
        await expectSwapSuccess(env, trader, pool, {
          zeroForOne: true,
          amountIn: parseUnits("2", 18),
        });
        await expectSwapSuccess(env, trader, pool, {
          zeroForOne: false,
          amountIn: parseUnits("2", 6),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        assert.match(
          message,
          /OracleStopLossTriggered/,
          `unexpected revert while draining value: ${message}`,
        );
        breached = true;
        break;
      }

      const [bid, ask] = testBidAskPriceQ64(1);
      const status = await sdk.getOracleStopLossAnyBinStatus({
        publicClient: env.publicClient,
        extension: stopLoss,
        dataProvider: env.dataProvider.address,
        pool,
        bidPriceX64: bid,
        askPriceX64: ask,
      });
      if (status.isAnyBinStopLossBreached) {
        breached = true;
        break;
      }
    }
    assert.equal(breached, true, "expected watermarks to breach after fee-draining round trips");

    // Next swap in a blocked direction must revert with stop-loss.
    const [bid, ask] = testBidAskPriceQ64(1);
    const finalStatus = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: env.publicClient,
      extension: stopLoss,
      dataProvider: env.dataProvider.address,
      pool,
      bidPriceX64: bid,
      askPriceX64: ask,
    });
    if (finalStatus.breachedBins.some((b) => b.blocksZeroForOne)) {
      await expectSwapRevertsStopLoss(env, trader, pool, {
        zeroForOne: true,
        amountIn: parseUnits("0.5", 18),
      });
    }
    if (finalStatus.breachedBins.some((b) => b.blocksOneForZero)) {
      await expectSwapRevertsStopLoss(env, trader, pool, {
        zeroForOne: false,
        amountIn: parseUnits("0.5", 6),
      });
    }
  });

  it("blocks a large trade after a significant oracle price drop", async () => {
    const { env, pool, stopLoss } = await setupPool({ drawdownE6: DRAWDOWN_E6 });

    // Normal trading at mid ≈ 1 establishes watermarks.
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: false,
      amountIn: parseUnits("3", 6),
    });
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: true,
      amountIn: parseUnits("2", 18),
    });

    // Significant mid crash: metricToken1 falls → blocks oneForZero (token1 in / token0 out).
    const [bid, ask] = await setOracleMid(env, 0.5);

    const status = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: env.publicClient,
      extension: stopLoss,
      dataProvider: env.dataProvider.address,
      pool,
      bidPriceX64: bid,
      askPriceX64: ask,
    });
    assert.ok(status.isAnyBinStopLossBreached, "price crash should breach stop-loss vs watermarks");
    assert.ok(
      status.breachedBins.some((b) => b.blocksOneForZero),
      "price drop should block oneForZero (token0 outflow)",
    );

    await expectSwapRevertsStopLoss(env, trader, pool, {
      zeroForOne: false,
      amountIn: parseUnits("50", 6),
    });

    // Opposite direction can still clear (metricToken0 rises when mid falls).
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: true,
      amountIn: parseUnits("1", 18),
    });
  });

  it("matches on-chain decay clearance after 12h idle time and pins historical blocks", async () => {
    const decayPerSecondE18 = 578_703_703_704n; // ~5%/day
    const { env, pool, stopLoss } = await setupPool({
      drawdownE6: DRAWDOWN_E6,
      decayPerSecondE18,
    });

    const startBlock = await env.publicClient.getBlock();
    const farDeadline = startBlock.timestamp + 1_000_000n;
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: false,
      amountIn: parseUnits("3", 6),
      deadline: farDeadline,
    });
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: true,
      amountIn: parseUnits("2", 18),
      deadline: farDeadline,
    });

    // Price drop breaches metricToken1 (blocks oneForZero); wait 12h so linear vs double-decay diverge.
    const [bid, ask] = await setOracleMid(env, 0.85);
    await networkHelpers.time.increase(43_200);

    const latestBlock = await env.publicClient.getBlock();
    const status = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: env.publicClient,
      extension: stopLoss,
      dataProvider: env.dataProvider.address,
      pool,
      bidPriceX64: bid,
      askPriceX64: ask,
    });

    assert.equal(status.blockNumber, latestBlock.number);
    assert.equal(status.blockTimestamp, latestBlock.timestamp);
    assert.equal(status.isAnyBinStopLossBreached, true);
    assert.equal(status.secondsUntilZeroForOneResumes, 0n);

    const wait = status.secondsUntilOneForZeroResumes;
    assert.ok(wait !== null && wait > 1n, `expected positive clearance wait, got ${wait}`);

    const breached = status.breachedBins.find((b) => b.blocksOneForZero)!;
    const stored = await sdk.getHighWatermarks(env.publicClient, stopLoss, pool, breached.binIdx);
    const current = await sdk.getCurrentHighWatermarks(
      env.publicClient,
      stopLoss,
      pool,
      breached.binIdx,
    );
    assert.ok(stored.token1 > current.hwm1, "stored watermark should remain undecayed");
    assert.ok(stored.lastDecayTs > 0, "lastDecayTs should be recorded");
    assert.equal(breached.highWatermark0, current.hwm0);
    assert.equal(breached.highWatermark1, current.hwm1);

    const doubleDecayedEstimate = sdk.secondsUntilStopLossClears({
      metric: breached.metricToken1,
      hwm: current.hwm1,
      drawdownE6: DRAWDOWN_E6,
      decayPerSecondE18,
    });
    assert.ok(
      doubleDecayedEstimate !== null && wait < doubleDecayedEstimate,
      `expected linear wait (${wait}) < double-decayed estimate (${doubleDecayedEstimate})`,
    );

    // 1 second before predicted clearance: still breached on-chain (and swap reverts).
    await networkHelpers.time.increaseTo(status.blockTimestamp + wait - 1n);
    const beforeClear = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: env.publicClient,
      extension: stopLoss,
      dataProvider: env.dataProvider.address,
      pool,
      bidPriceX64: bid,
      askPriceX64: ask,
    });
    assert.equal(beforeClear.secondsUntilOneForZeroResumes, 1n);
    const currentBefore = await sdk.getCurrentHighWatermarks(
      env.publicClient,
      stopLoss,
      pool,
      breached.binIdx,
    );
    assert.equal(
      sdk.isStopLossMetricBreached(breached.metricToken1, currentBefore.hwm1, DRAWDOWN_E6),
      true,
    );
    const probeSwap = buildExactInputSingleTestParams(env, pool, {
      recipient: trader.account.address,
      zeroForOne: false,
      amountIn: 100n,
      deadline: farDeadline,
    });
    const probeCalldata = sdk.encodeExactInputSingleCalldata(probeSwap);
    // Use `call` pinned to `beforeClear.blockNumber` so block.timestamp stays strictly at T + wait - 1.
    await assert.rejects(
      () =>
        env.publicClient.call({
          account: trader.account.address,
          to: env.simpleRouter.address,
          data: probeCalldata,
          blockNumber: beforeClear.blockNumber,
        }),
      /OracleStopLossTriggered/,
    );

    // Explicit historical blockNumber reproduces the earlier snapshot.
    const pinned = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: env.publicClient,
      extension: stopLoss,
      dataProvider: env.dataProvider.address,
      pool,
      bidPriceX64: bid,
      askPriceX64: ask,
      blockNumber: status.blockNumber,
    });
    assert.equal(pinned.blockNumber, status.blockNumber);
    assert.equal(pinned.blockTimestamp, status.blockTimestamp);
    assert.equal(pinned.secondsUntilOneForZeroResumes, wait);

    // At predicted clearance timestamp: fixed-input condition clears on-chain (and swap succeeds).
    await networkHelpers.time.increaseTo(status.blockTimestamp + wait);
    const atClear = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: env.publicClient,
      extension: stopLoss,
      dataProvider: env.dataProvider.address,
      pool,
      bidPriceX64: bid,
      askPriceX64: ask,
    });
    assert.equal(atClear.secondsUntilOneForZeroResumes, 0n);
    const currentAt = await sdk.getCurrentHighWatermarks(
      env.publicClient,
      stopLoss,
      pool,
      breached.binIdx,
    );
    assert.equal(
      sdk.isStopLossMetricBreached(breached.metricToken1, currentAt.hwm1, DRAWDOWN_E6),
      false,
    );
    await env.publicClient.call({
      account: trader.account.address,
      to: env.simpleRouter.address,
      data: probeCalldata,
      blockNumber: atClear.blockNumber,
    });
    await expectSwapSuccess(env, trader, pool, probeSwap);
  });

  it("matches on-chain decay clearance after 12h idle time for zeroForOne", async () => {
    const decayPerSecondE18 = 578_703_703_704n; // ~5%/day
    const { env, pool, stopLoss } = await setupPool({
      drawdownE6: DRAWDOWN_E6,
      decayPerSecondE18,
    });

    const startBlock = await env.publicClient.getBlock();
    const farDeadline = startBlock.timestamp + 1_000_000n;
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: false,
      amountIn: parseUnits("3", 6),
      deadline: farDeadline,
    });
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: true,
      amountIn: parseUnits("2", 18),
      deadline: farDeadline,
    });

    // Large initial swap leaves bin 0 with both token0 and token1, then price rise breaches metricToken0 (blocks zeroForOne).
    await expectSwapSuccess(env, trader, pool, {
      zeroForOne: false,
      amountIn: parseUnits("50", 6),
      deadline: farDeadline,
    });
    const [bid, ask] = await setOracleMid(env, 1.5);
    await networkHelpers.time.increase(43_200);

    const status = await sdk.getOracleStopLossAnyBinStatus({
      publicClient: env.publicClient,
      extension: stopLoss,
      dataProvider: env.dataProvider.address,
      pool,
      bidPriceX64: bid,
      askPriceX64: ask,
    });
    assert.equal(status.secondsUntilOneForZeroResumes, 0n);
    const wait = status.secondsUntilZeroForOneResumes;
    assert.ok(wait !== null && wait > 1n, `expected positive clearance wait, got ${wait}`);

    const breached = status.breachedBins.find((b) => b.blocksZeroForOne)!;
    const current = await sdk.getCurrentHighWatermarks(
      env.publicClient,
      stopLoss,
      pool,
      breached.binIdx,
    );
    const doubleDecayedEstimate = sdk.secondsUntilStopLossClears({
      metric: breached.metricToken0,
      hwm: current.hwm0,
      drawdownE6: DRAWDOWN_E6,
      decayPerSecondE18,
    });
    assert.ok(doubleDecayedEstimate !== null && wait < doubleDecayedEstimate);

    const probeSwap = buildExactInputSingleTestParams(env, pool, {
      recipient: trader.account.address,
      zeroForOne: true,
      amountIn: parseUnits("0.0001", 18), // token0 is 18 decimals; 100 wei rounds to 0 of 6-decimal token1
      deadline: farDeadline,
    });
    const probeCalldata = sdk.encodeExactInputSingleCalldata(probeSwap);

    await networkHelpers.time.increaseTo(status.blockTimestamp + wait - 1n);
    const beforeBlock = await env.publicClient.getBlock();
    const beforeClear = await sdk.getCurrentHighWatermarks(
      env.publicClient,
      stopLoss,
      pool,
      breached.binIdx,
    );
    assert.equal(
      sdk.isStopLossMetricBreached(breached.metricToken0, beforeClear.hwm0, DRAWDOWN_E6),
      true,
    );
    await assert.rejects(
      () =>
        env.publicClient.call({
          account: trader.account.address,
          to: env.simpleRouter.address,
          data: probeCalldata,
          blockNumber: beforeBlock.number,
        }),
      /OracleStopLossTriggered/,
    );

    await networkHelpers.time.increaseTo(status.blockTimestamp + wait);
    const atBlock = await env.publicClient.getBlock();
    const atClear = await sdk.getCurrentHighWatermarks(
      env.publicClient,
      stopLoss,
      pool,
      breached.binIdx,
    );
    assert.equal(
      sdk.isStopLossMetricBreached(breached.metricToken0, atClear.hwm0, DRAWDOWN_E6),
      false,
    );
    await env.publicClient.call({
      account: trader.account.address,
      to: env.simpleRouter.address,
      data: probeCalldata,
      blockNumber: atBlock.number,
    });
  });
});
