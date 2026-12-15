/**
 * End-to-end tests for MetricOmmPoolLiquidityZap against local Hardhat deployments.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { isAddressEqual, parseEther, parseUnits, type Address } from "viem";
import * as sdk from "../src/index.js";
import {
  createPoolForPair,
  deployOracleForPair,
  seedPoolLiquidity,
  STOP_LOSS_LIQUIDITY_DELTAS,
} from "./shared/poolLiquidity.js";
import {
  createPoolViaFactory,
  deployLinkedLiquidityZap,
  deployMetricTestEnv,
} from "./shared/testEnv.js";

const ERC20_BALANCE_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const WETH_POOL_SALT =
  "0x00000000000000000000000000000000000000000000000000000000000000d1" as const;

async function getDeadline(publicClient: any): Promise<bigint> {
  const block = await publicClient.getBlock();
  return block.timestamp + 3_600n;
}

describe("MetricOmmPoolLiquidityZap E2E", () => {
  it("single-sided token0 zap: buildZapInParams -> estimateZapSwap -> simulateZapIn -> zapIn", async () => {
    const { viem } = await network.connect("hardhat");
    const [deployer, lp] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);
    const zap = await deployLinkedLiquidityZap(viem, env.factory.address, env.weth.address);

    const pool = await createPoolViaFactory(env, deployer);
    await seedPoolLiquidity(env, deployer, pool, env.token0.address, env.token1.address, 0n, {
      deltas: STOP_LOSS_LIQUIDITY_DELTAS,
    });

    const amount0In = parseUnits("100", 18);
    await env.token0.write.mint([lp.account.address, amount0In]);
    await env.token0.write.approve([zap.address, amount0In], { account: lp.account });

    const deadline = await getDeadline(env.publicClient);
    const zapParams = await sdk.buildZapInParams({
      publicClient: env.publicClient,
      pool,
      owner: lp.account.address,
      bins: [-2, -1, 0, 1, 2],
      weights: [1, 2, 3, 2, 1],
      amount0In,
      amount1In: 0n,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline,
      salt: 1n,
      factoryAddress: env.factory.address,
      dataProviderAddress: env.dataProvider.address,
    });

    const estimate = await sdk.estimateZapSwap({
      publicClient: env.publicClient,
      params: zapParams,
      liquidityZapAddress: zap.address,
    });
    assert.equal(estimate.swapNeeded, true);
    assert.equal(estimate.zeroForOne, true);
    assert.ok(estimate.amountIn > 0n && estimate.amountIn < amount0In);

    const preview = await sdk.simulateZapIn({
      publicClient: env.publicClient,
      params: zapParams,
      account: lp.account,
      liquidityZapAddress: zap.address,
    });
    assert.ok(preview.swapCount >= 1n);
    assert.ok(preview.swapDelta0 < 0n);
    assert.ok(preview.swapDelta1 > 0n);
    assert.ok(preview.amount0Deposited > 0n);
    assert.ok(preview.amount1Deposited > 0n);
    assert.equal(preview.shares.length, 5);
    assert.ok(preview.shares.every((s) => s > 0n));

    const protectedParams: sdk.ZapInParams = {
      ...zapParams,
      minAmount0Deposited: (preview.amount0Deposited * 99n) / 100n,
      minAmount1Deposited: (preview.amount1Deposited * 99n) / 100n,
    };

    const hash = await lp.sendTransaction({
      to: zap.address,
      data: sdk.encodeZapInCalldata(protectedParams),
    });
    await env.publicClient.waitForTransactionReceipt({ hash });

    const sharesAfter = await sdk.getPositionSharesForBins(
      env.publicClient,
      env.dataProvider.address,
      pool,
      lp.account.address,
      1n,
      [-2, -1, 0, 1, 2],
    );
    assert.deepEqual(
      sharesAfter.map((s) => s.shares),
      [...preview.shares],
    );

    const zapToken0 = await env.publicClient.readContract({
      address: env.token0.address,
      abi: ERC20_BALANCE_ABI,
      functionName: "balanceOf",
      args: [zap.address],
    });
    const zapToken1 = await env.publicClient.readContract({
      address: env.token1.address,
      abi: ERC20_BALANCE_ABI,
      functionName: "balanceOf",
      args: [zap.address],
    });
    assert.equal(zapToken0, 0n);
    assert.equal(zapToken1, 0n);
  });

  it("single-sided native ETH zap refunds excess ETH via multicall", async () => {
    const { viem } = await network.connect("hardhat");
    const [deployer, lp] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);
    const zap = await deployLinkedLiquidityZap(viem, env.factory.address, env.weth.address);

    const wethOracle = await deployOracleForPair(viem, env.weth.address, env.token1.address);
    const pool = await createPoolForPair(
      env,
      deployer,
      env.weth.address,
      env.token1.address,
      wethOracle,
      WETH_POOL_SALT,
    );
    await seedPoolLiquidity(env, deployer, pool, env.weth.address, env.token1.address, 0n);

    const immutables = await sdk.getPoolImmutables(env.publicClient, env.factory.address, pool);
    const wethIsToken0 = isAddressEqual(immutables.token0, env.weth.address);
    const wethAmountIn = parseEther("2");
    const sentEth = parseEther("3");
    const deadline = await getDeadline(env.publicClient);
    const zapParams = await sdk.buildZapInParams({
      publicClient: env.publicClient,
      pool,
      owner: lp.account.address,
      bins: [-2, -1, 0, 1, 2],
      amount0In: wethIsToken0 ? wethAmountIn : 0n,
      amount1In: wethIsToken0 ? 0n : wethAmountIn,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline,
      salt: 2n,
      factoryAddress: env.factory.address,
      dataProviderAddress: env.dataProvider.address,
    });

    const ethBefore = await env.publicClient.getBalance({ address: lp.account.address });
    const hash = await lp.sendTransaction({
      to: zap.address,
      data: sdk.prepareZapInSupportingNativePaymentCalldata(zapParams),
      value: sentEth,
    });
    const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
    const gasCost = receipt.gasUsed * receipt.effectiveGasPrice;
    const ethAfter = await env.publicClient.getBalance({ address: lp.account.address });

    // Only wethAmountIn (2 ETH) + gas should leave lp's ETH balance; the extra 1 ETH is refunded.
    assert.equal(ethBefore - ethAfter - gasCost, wethAmountIn);
    assert.equal(await env.publicClient.getBalance({ address: zap.address }), 0n);

    const shares = await sdk.getPositionSharesForBins(
      env.publicClient,
      env.dataProvider.address,
      pool,
      lp.account.address,
      2n,
      [-2, -1, 0, 1, 2],
    );
    assert.ok(shares.every((s) => s.shares > 0n));
  });

  it("zapInThisPayer spends pulled balances via multicall and sweeps refunds", async () => {
    const { viem } = await network.connect("hardhat");
    const [deployer, lp] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);
    const zap = await deployLinkedLiquidityZap(viem, env.factory.address, env.weth.address);

    const pool = await createPoolViaFactory(env, deployer);
    await seedPoolLiquidity(env, deployer, pool, env.token0.address, env.token1.address, 0n, {
      deltas: STOP_LOSS_LIQUIDITY_DELTAS,
    });

    const amount0In = parseUnits("100", 18);
    const amount1In = parseUnits("100", 6);
    await env.token0.write.mint([lp.account.address, amount0In]);
    await env.token1.write.mint([lp.account.address, amount1In]);
    await env.token0.write.approve([zap.address, amount0In], { account: lp.account });
    await env.token1.write.approve([zap.address, amount1In], { account: lp.account });

    const deadline = await getDeadline(env.publicClient);
    const thisPayerParams: sdk.ZapInParams = {
      pool,
      owner: lp.account.address,
      salt: 3n,
      weights: sdk.buildZapWeights([-2, -1, 0, 1, 2]),
      amount0In: sdk.PAYER_BALANCE,
      amount1In: sdk.PAYER_BALANCE,
      minAmount0Deposited: 0n,
      minAmount1Deposited: 0n,
      maxDeviationE6: 10_000,
      valueWeights: true,
      binPositionBounds: sdk.UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS,
      refundTo: zap.address,
      deadline,
    };

    const multicallData = sdk.encodeMulticallCalldata([
      sdk.encodePullCalldata(env.token0.address as Address, amount0In),
      sdk.encodePullCalldata(env.token1.address as Address, amount1In),
      sdk.encodeZapInThisPayerCalldata(thisPayerParams),
      sdk.encodeSweepTokenCalldata(env.token0.address as Address, 0n, lp.account.address),
      sdk.encodeSweepTokenCalldata(env.token1.address as Address, 0n, lp.account.address),
    ]);

    const hash = await lp.sendTransaction({
      to: zap.address,
      data: multicallData,
    });
    await env.publicClient.waitForTransactionReceipt({ hash });

    const shares = await sdk.getPositionSharesForBins(
      env.publicClient,
      env.dataProvider.address,
      pool,
      lp.account.address,
      3n,
      [-2, -1, 0, 1, 2],
    );
    assert.ok(shares.every((s) => s.shares > 0n));

    const zapToken0 = await env.publicClient.readContract({
      address: env.token0.address,
      abi: ERC20_BALANCE_ABI,
      functionName: "balanceOf",
      args: [zap.address],
    });
    const zapToken1 = await env.publicClient.readContract({
      address: env.token1.address,
      abi: ERC20_BALANCE_ABI,
      functionName: "balanceOf",
      args: [zap.address],
    });
    assert.equal(zapToken0, 0n);
    assert.equal(zapToken1, 0n);
  });

  it("allowFailure wraps zap in sequence so a failing direct zap soft-fails without reverting", async () => {
    const { viem } = await network.connect("hardhat");
    const [deployer, lp] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);
    const zap = await deployLinkedLiquidityZap(viem, env.factory.address, env.weth.address);

    const pool = await createPoolViaFactory(env, deployer);
    await seedPoolLiquidity(env, deployer, pool, env.token0.address, env.token1.address, 0n, {
      deltas: STOP_LOSS_LIQUIDITY_DELTAS,
    });

    const amount0In = parseUnits("100", 18);
    await env.token0.write.mint([lp.account.address, amount0In]);
    await env.token0.write.approve([zap.address, amount0In], { account: lp.account });

    const deadline = await getDeadline(env.publicClient);
    const failingParams = await sdk.buildZapInParams({
      publicClient: env.publicClient,
      pool,
      owner: lp.account.address,
      bins: [-2, -1, 0, 1, 2],
      amount0In,
      amount1In: 0n,
      minAmount0Deposited: sdk.MAX_UINT128,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline,
      salt: 4n,
      factoryAddress: env.factory.address,
      dataProviderAddress: env.dataProvider.address,
    });

    const data = sdk.prepareZapInCalldata({ params: failingParams, allowFailure: true });
    const sim = await env.publicClient.call({
      account: lp.account.address,
      to: zap.address,
      data,
    });
    assert.ok(sim.data);

    const hash = await lp.sendTransaction({ to: zap.address, data });
    const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");

    const lpToken0After = await env.publicClient.readContract({
      address: env.token0.address,
      abi: ERC20_BALANCE_ABI,
      functionName: "balanceOf",
      args: [lp.account.address],
    });
    assert.equal(lpToken0After, amount0In);
  });

  it("allowFailure refunds ETH sent with a failing zap that declares no native leg", async () => {
    const { viem } = await network.connect("hardhat");
    const [deployer, lp] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);
    const zap = await deployLinkedLiquidityZap(viem, env.factory.address, env.weth.address);

    const pool = await createPoolViaFactory(env, deployer);
    await seedPoolLiquidity(env, deployer, pool, env.token0.address, env.token1.address, 0n, {
      deltas: STOP_LOSS_LIQUIDITY_DELTAS,
    });

    const amount0In = parseUnits("100", 18);
    await env.token0.write.mint([lp.account.address, amount0In]);
    await env.token0.write.approve([zap.address, amount0In], { account: lp.account });

    const failingParams = await sdk.buildZapInParams({
      publicClient: env.publicClient,
      pool,
      owner: lp.account.address,
      bins: [-2, -1, 0, 1, 2],
      amount0In,
      amount1In: 0n,
      minAmount0Deposited: sdk.MAX_UINT128,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline: await getDeadline(env.publicClient),
      salt: 5n,
      factoryAddress: env.factory.address,
      dataProviderAddress: env.dataProvider.address,
    });

    const data = sdk.prepareZapInCalldata({ params: failingParams, allowFailure: true });
    const sentEth = parseEther("1");
    const ethBefore = await env.publicClient.getBalance({ address: lp.account.address });
    const hash = await lp.sendTransaction({ to: zap.address, data, value: sentEth });
    const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");

    const gas = receipt.gasUsed * receipt.effectiveGasPrice;
    const ethAfter = await env.publicClient.getBalance({ address: lp.account.address });
    assert.equal(ethBefore - ethAfter, gas, "msg.value must come back on soft failure");
    assert.equal(await env.publicClient.getBalance({ address: zap.address }), 0n);
  });

  async function deployDirectZapEnv(viem: any, salt: bigint) {
    const [deployer, lp] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);
    const zap = await deployLinkedLiquidityZap(viem, env.factory.address, env.weth.address);
    const pool = await createPoolViaFactory(env, deployer);
    await seedPoolLiquidity(env, deployer, pool, env.token0.address, env.token1.address, 0n, {
      deltas: STOP_LOSS_LIQUIDITY_DELTAS,
    });

    const amount0In = parseUnits("100", 18);
    await env.token0.write.mint([lp.account.address, amount0In]);
    await env.token0.write.approve([zap.address, amount0In], { account: lp.account });
    const params = await sdk.buildZapInParams({
      publicClient: env.publicClient,
      pool,
      owner: lp.account.address,
      bins: [-2, -1, 0, 1, 2],
      weights: [1, 2, 3, 2, 1],
      amount0In,
      amount1In: 0n,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline: await getDeadline(env.publicClient),
      salt,
      factoryAddress: env.factory.address,
      dataProviderAddress: env.dataProvider.address,
    });
    const positionShares = async () =>
      (
        await sdk.getPositionSharesForBins(
          env.publicClient,
          env.dataProvider.address,
          pool,
          lp.account.address,
          salt,
          [-2, -1, 0, 1, 2],
        )
      ).map((bin) => bin.shares);
    return { env, lp, zap, params, positionShares };
  }

  it("a succeeding allowFailure zap deposits when sent with a gas limit from the strict calldata", async () => {
    const { viem } = await network.connect("hardhat");
    const { env, lp, zap, params, positionShares } = await deployDirectZapEnv(viem, 6n);

    // Estimating the soft-failing calldata can settle on a limit where the zap runs out of gas
    // and soft-fails, so estimate the strict calldata and pass the gas explicitly.
    const strictGas = await env.publicClient.estimateGas({
      account: lp.account.address,
      to: zap.address,
      data: sdk.prepareZapInCalldata({ params, allowFailure: false }),
    });
    const data = sdk.prepareZapInCalldata({ params, allowFailure: true });
    const hash = await lp.sendTransaction({ to: zap.address, data, gas: (strictGas * 5n) / 4n });
    const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");
    assert.ok((await positionShares()).every((shares) => shares > 0n));
  });

  it("a succeeding allowFailure zap returns ETH sent with it when no leg is native", async () => {
    const { viem } = await network.connect("hardhat");
    const { env, lp, zap, params, positionShares } = await deployDirectZapEnv(viem, 7n);

    const strictGas = await env.publicClient.estimateGas({
      account: lp.account.address,
      to: zap.address,
      data: sdk.prepareZapInCalldata({ params, allowFailure: false }),
    });
    const data = sdk.prepareZapInCalldata({ params, allowFailure: true });
    const ethBefore = await env.publicClient.getBalance({ address: lp.account.address });
    const hash = await lp.sendTransaction({
      to: zap.address,
      data,
      value: parseEther("1"),
      gas: (strictGas * 5n) / 4n,
    });
    const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");
    assert.ok((await positionShares()).every((shares) => shares > 0n));

    const gas = receipt.gasUsed * receipt.effectiveGasPrice;
    const ethAfter = await env.publicClient.getBalance({ address: lp.account.address });
    assert.equal(
      ethBefore - ethAfter,
      gas,
      "unspent msg.value must come back after a successful zap",
    );
    assert.equal(await env.publicClient.getBalance({ address: zap.address }), 0n);
  });

  it("allowFailure wraps native ETH zap in sequence and refunds msg.value on failure", async () => {
    const { viem } = await network.connect("hardhat");
    const [deployer, lp] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);
    const zap = await deployLinkedLiquidityZap(viem, env.factory.address, env.weth.address);

    const wethOracle = await deployOracleForPair(viem, env.weth.address, env.token1.address);
    const pool = await createPoolForPair(
      env,
      deployer,
      env.weth.address,
      env.token1.address,
      wethOracle,
      WETH_POOL_SALT,
    );
    await seedPoolLiquidity(env, deployer, pool, env.weth.address, env.token1.address, 0n);

    const immutables = await sdk.getPoolImmutables(env.publicClient, env.factory.address, pool);
    const wethIsToken0 = isAddressEqual(immutables.token0, env.weth.address);
    const sentEth = parseEther("2");
    const deadline = await getDeadline(env.publicClient);
    const failingParams = await sdk.buildZapInParams({
      publicClient: env.publicClient,
      pool,
      owner: lp.account.address,
      bins: [-2, -1, 0, 1, 2],
      amount0In: wethIsToken0 ? sentEth : 0n,
      amount1In: wethIsToken0 ? 0n : sentEth,
      minAmount0Deposited: sdk.MAX_UINT128,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline,
      salt: 5n,
      factoryAddress: env.factory.address,
      dataProviderAddress: env.dataProvider.address,
    });

    const data = sdk.prepareZapInCalldata({
      params: failingParams,
      token0: wethIsToken0 ? { kind: "native" } : { kind: "direct" },
      token1: wethIsToken0 ? { kind: "direct" } : { kind: "native" },
      allowFailure: true,
    });

    const ethBefore = await env.publicClient.getBalance({ address: lp.account.address });
    const hash = await lp.sendTransaction({ to: zap.address, data, value: sentEth });
    const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");

    const gasCost = receipt.gasUsed * receipt.effectiveGasPrice;
    const ethAfter = await env.publicClient.getBalance({ address: lp.account.address });
    assert.equal(ethBefore - ethAfter, gasCost);
    assert.equal(await env.publicClient.getBalance({ address: zap.address }), 0n);
  });

  it("allowFailure + minGas floors eth_estimateGas and emits full decoded SequenceStepFailed", async () => {
    const { viem } = await network.connect("hardhat");
    const [deployer, lp] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);
    const zap = await deployLinkedLiquidityZap(viem, env.factory.address, env.weth.address);

    const pool = await createPoolViaFactory(env, deployer);
    await seedPoolLiquidity(env, deployer, pool, env.token0.address, env.token1.address, 0n, {
      deltas: STOP_LOSS_LIQUIDITY_DELTAS,
    });

    const amount0In = parseUnits("100", 18);
    await env.token0.write.mint([lp.account.address, amount0In]);
    await env.token0.write.approve([zap.address, amount0In], { account: lp.account });

    const deadline = await getDeadline(env.publicClient);
    const failingParams = await sdk.buildZapInParams({
      publicClient: env.publicClient,
      pool,
      owner: lp.account.address,
      bins: [-2, -1, 0, 1, 2],
      amount0In,
      amount1In: 0n,
      minAmount0Deposited: sdk.MAX_UINT128,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline,
      salt: 6n,
      factoryAddress: env.factory.address,
      dataProviderAddress: env.dataProvider.address,
    });

    const minGas = 1_200_000n;
    const dataWithoutFloor = sdk.prepareZapInCalldata({
      params: failingParams,
      allowFailure: true,
    });
    const dataWithFloor = sdk.prepareZapInCalldata({
      params: failingParams,
      allowFailure: true,
      minGas,
    });

    const estWithout = await env.publicClient.estimateGas({
      account: lp.account.address,
      to: zap.address,
      data: dataWithoutFloor,
    });
    const estWith = await env.publicClient.estimateGas({
      account: lp.account.address,
      to: zap.address,
      data: dataWithFloor,
    });
    assert.ok(estWithout < minGas, `expected soft-fail without floor (${estWithout}) < ${minGas}`);
    assert.ok(estWith >= minGas, `expected estimateGas with floor (${estWith}) >= ${minGas}`);

    const hash = await lp.sendTransaction({ to: zap.address, data: dataWithFloor, gas: estWith });
    const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");

    const parsed = sdk.parseSequenceStepFailedLogs(receipt.logs, { address: zap.address });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.stepIndex, 1);
    assert.equal(parsed[0]!.decoded?.errorName, "InsufficientDeposit");
    assert.equal(parsed[0]!.isEmptyRevert, false);
    assert.equal(parsed[0]!.isLegacy, false);
  });
});
