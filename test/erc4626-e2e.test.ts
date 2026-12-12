/**
 * Local Hardhat E2E tests for ERC-4626 swap, liquidity-add, and zap settlement flows
 * using MockERC4626 at a non-1:1 share rate (1.25x, mirroring wNVDAx/NVDAx + USDC).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { erc20Abi, isAddressEqual, parseUnits, type Address } from "viem";
import * as sdk from "../src/index.js";
import {
  createPoolForPair,
  deployOracleForPair,
  seedPoolLiquidity,
  STOP_LOSS_LIQUIDITY_DELTAS,
} from "./shared/poolLiquidity.js";
import {
  deployLinkedLiquidityZap,
  deployMetricTestEnv,
  type MetricTestEnv,
} from "./shared/testEnv.js";

const VAULT_POOL_SALT =
  "0x0000000000000000000000000000000000000000000000000000000000000e46" as const;

async function deployVaultEnv(viem: any) {
  const [deployer, user] = await viem.getWalletClients();
  const env = await deployMetricTestEnv(viem, deployer);
  const zap = await deployLinkedLiquidityZap(viem, env.factory.address, env.weth.address);

  // Underlying xStock-like token (18 dec) wrapped by MockERC4626, paired with 6-dec token1 (USDC-like).
  const asset = await viem.deployContract("MockERC20", ["NVDA xStock", "NVDAx", 18]);
  const vault = await viem.deployContract("MockERC4626", [asset.address]);

  // Seed vault and donate 25% extra assets so 1 share = 1.25 underlying assets (non-1:1 rate).
  const initialDeposit = parseUnits("800000", 18);
  const donation = parseUnits("200000", 18);
  await asset.write.mint([deployer.account.address, initialDeposit + donation]);
  await asset.write.approve([vault.address, initialDeposit]);
  await vault.write.deposit([initialDeposit, deployer.account.address]);
  await asset.write.transfer([vault.address, donation]);

  const oracle = await deployOracleForPair(viem, vault.address, env.token1.address);
  const pool = await createPoolForPair(
    env,
    deployer,
    vault.address,
    env.token1.address,
    oracle,
    VAULT_POOL_SALT,
  );

  // Approve vault shares on liquidityAdder and seed deep pool liquidity.
  await vault.write.approve([env.liquidityAdder.address, initialDeposit]);
  await seedPoolLiquidity(env, deployer, pool, vault.address, env.token1.address, 0n, {
    deltas: STOP_LOSS_LIQUIDITY_DELTAS,
    extraTokens: [
      {
        address: vault.address,
        decimals: 18,
        write: {
          mint: async () => {},
          approve: vault.write.approve,
        },
      },
    ],
  });

  const immutables = await sdk.getPoolImmutables(env.publicClient, env.factory.address, pool);
  const vaultIsToken0 = isAddressEqual(immutables.token0, vault.address);

  return { env, deployer, user, zap, asset, vault, pool, vaultIsToken0 };
}

async function balanceOf(env: MetricTestEnv, token: Address, account: Address): Promise<bigint> {
  return env.publicClient.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account],
  });
}

async function getDeadline(env: MetricTestEnv): Promise<bigint> {
  const block = await env.publicClient.getBlock();
  return block.timestamp + 3_600n;
}

describe("ERC-4626 E2E (NVDAx / wNVDAx style non-1:1 vault)", () => {
  it("swaps underlying -> USDC (exact-in), USDC -> underlying (exact-in), and underlying -> USDC (exact-out with refund)", async () => {
    const { viem } = await network.connect("hardhat");
    const { env, user, asset, vault, pool, vaultIsToken0 } = await deployVaultEnv(viem);
    const deadline = await getDeadline(env);

    // 1. Sell underlying NVDAx -> USDC (exact-in)
    const assetIn = parseUnits("50", 18);
    await asset.write.mint([user.account.address, assetIn]);
    await asset.write.approve([env.simpleRouter.address, assetIn], { account: user.account });

    const sellData = sdk.prepareExactInputSingleSwapCalldata({
      params: {
        pool,
        tokenIn: vault.address,
        tokenOut: env.token1.address,
        zeroForOne: vaultIsToken0,
        amountIn: 0n, // replaced by PAYER_BALANCE
        amountOutMinimum: 1n,
        recipient: user.account.address,
        deadline,
        priceLimitX64: vaultIsToken0 ? 0n : sdk.MAX_UINT128,
      },
      simpleRouter: env.simpleRouter.address,
      input: { kind: "erc4626Asset", asset: asset.address, amount: assetIn },
    });

    const usdcBefore = await balanceOf(env, env.token1.address, user.account.address);
    const sellHash = await user.sendTransaction({ to: env.simpleRouter.address, data: sellData });
    await env.publicClient.waitForTransactionReceipt({ hash: sellHash });

    const usdcReceived =
      (await balanceOf(env, env.token1.address, user.account.address)) - usdcBefore;
    assert.ok(usdcReceived > 0n);
    assert.equal(await balanceOf(env, asset.address, user.account.address), 0n);
    assert.equal(await balanceOf(env, asset.address, env.simpleRouter.address), 0n);
    assert.equal(await balanceOf(env, vault.address, env.simpleRouter.address), 0n);

    // 2. Buy underlying NVDAx with USDC (exact-in, enforcing underlying amountOutMinimum > 0)
    const usdcIn = parseUnits("20", 6);
    await env.token1.write.approve([env.simpleRouter.address, usdcIn], { account: user.account });

    const buyData = sdk.prepareExactInputSingleSwapCalldata({
      params: {
        pool,
        tokenIn: env.token1.address,
        tokenOut: vault.address,
        zeroForOne: !vaultIsToken0,
        amountIn: usdcIn,
        amountOutMinimum: 1n,
        recipient: user.account.address,
        deadline,
        priceLimitX64: !vaultIsToken0 ? 0n : sdk.MAX_UINT128,
      },
      simpleRouter: env.simpleRouter.address,
      output: {
        kind: "erc4626Asset",
        asset: asset.address,
        amountOutMinimum: parseUnits("10", 18),
      },
    });

    const buyHash = await user.sendTransaction({ to: env.simpleRouter.address, data: buyData });
    await env.publicClient.waitForTransactionReceipt({ hash: buyHash });

    const assetBought = await balanceOf(env, asset.address, user.account.address);
    assert.ok(assetBought >= parseUnits("10", 18));
    assert.equal(await balanceOf(env, vault.address, env.simpleRouter.address), 0n);
    assert.equal(await balanceOf(env, asset.address, env.simpleRouter.address), 0n);

    // 3. Exact-out swap: spend underlying NVDAx for exact 5 USDC, refunding unused shares as NVDAx
    const exactOutBudget = parseUnits("20", 18);
    await asset.write.mint([user.account.address, exactOutBudget]);
    await asset.write.approve([env.simpleRouter.address, exactOutBudget], {
      account: user.account,
    });
    const assetBeforeExactOut = await balanceOf(env, asset.address, user.account.address);
    const usdcBeforeExactOut = await balanceOf(env, env.token1.address, user.account.address);
    const exactUsdcOut = parseUnits("5", 6);

    const exactOutData = sdk.prepareExactOutputSingleSwapCalldata({
      params: {
        pool,
        tokenIn: vault.address,
        tokenOut: env.token1.address,
        zeroForOne: vaultIsToken0,
        amountOut: exactUsdcOut,
        amountInMaximum: parseUnits("20", 18),
        recipient: user.account.address,
        deadline,
        priceLimitX64: vaultIsToken0 ? 0n : sdk.MAX_UINT128,
      },
      simpleRouter: env.simpleRouter.address,
      refundRecipient: user.account.address,
      input: { kind: "erc4626Asset", asset: asset.address, amount: exactOutBudget },
    });

    const exactOutHash = await user.sendTransaction({
      to: env.simpleRouter.address,
      data: exactOutData,
    });
    await env.publicClient.waitForTransactionReceipt({ hash: exactOutHash });

    assert.equal(
      (await balanceOf(env, env.token1.address, user.account.address)) - usdcBeforeExactOut,
      exactUsdcOut,
    );
    // Unused budget was unwrapped and returned as underlying NVDAx.
    const assetAfterExactOut = await balanceOf(env, asset.address, user.account.address);
    assert.ok(assetAfterExactOut > assetBeforeExactOut - exactOutBudget);
    assert.equal(await balanceOf(env, vault.address, env.simpleRouter.address), 0n);
    assert.equal(await balanceOf(env, asset.address, env.simpleRouter.address), 0n);
  });

  it("zaps single-sided underlying NVDAx into a (wNVDAx, USDC) pool via prepareZapInCalldata", async () => {
    const { viem } = await network.connect("hardhat");
    const { env, user, zap, asset, vault, pool, vaultIsToken0 } = await deployVaultEnv(viem);
    const deadline = await getDeadline(env);

    const assetIn = parseUnits("100", 18);
    await asset.write.mint([user.account.address, assetIn]);
    await asset.write.approve([zap.address, assetIn], { account: user.account });

    const zapParams = await sdk.buildZapInParams({
      publicClient: env.publicClient,
      pool,
      owner: user.account.address,
      bins: [-2, -1, 0, 1, 2],
      weights: [1, 2, 3, 2, 1],
      amount0In: vaultIsToken0 ? sdk.PAYER_BALANCE : 0n,
      amount1In: vaultIsToken0 ? 0n : sdk.PAYER_BALANCE,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline,
      salt: 11n,
      factoryAddress: env.factory.address,
      dataProviderAddress: env.dataProvider.address,
    });

    const vaultLeg: sdk.LiquidityLegSettlement = {
      kind: "erc4626Asset",
      vault: vault.address,
      asset: asset.address,
      amount: assetIn,
    };
    const usdcLeg: sdk.LiquidityLegSettlement = { kind: "direct", token: env.token1.address };

    const data = sdk.prepareZapInCalldata({
      params: zapParams,
      liquidityZap: zap.address,
      refundRecipient: user.account.address,
      token0: vaultIsToken0 ? vaultLeg : usdcLeg,
      token1: vaultIsToken0 ? usdcLeg : vaultLeg,
    });

    const hash = await user.sendTransaction({ to: zap.address, data });
    await env.publicClient.waitForTransactionReceipt({ hash });

    const shares = await sdk.getPositionSharesForBins(
      env.publicClient,
      env.dataProvider.address,
      pool,
      user.account.address,
      11n,
      [-2, -1, 0, 1, 2],
    );
    assert.ok(shares.every((s) => s.shares > 0n));

    // Zap contract holds zero leftover vault shares, underlying asset, or USDC.
    assert.equal(await balanceOf(env, vault.address, zap.address), 0n);
    assert.equal(await balanceOf(env, asset.address, zap.address), 0n);
    assert.equal(await balanceOf(env, env.token1.address, zap.address), 0n);
  });

  it("vault zaps return ETH sent with them when no leg is native, with and without allowFailure", async () => {
    const { viem } = await network.connect("hardhat");
    const { env, user, zap, asset, vault, pool, vaultIsToken0 } = await deployVaultEnv(viem);

    for (const [allowFailure, salt] of [
      [false, 12n],
      [true, 13n],
    ] as const) {
      const assetIn = parseUnits("100", 18);
      await asset.write.mint([user.account.address, assetIn]);
      await asset.write.approve([zap.address, assetIn], { account: user.account });

      const zapParams = await sdk.buildZapInParams({
        publicClient: env.publicClient,
        pool,
        owner: user.account.address,
        bins: [-2, -1, 0, 1, 2],
        weights: [1, 2, 3, 2, 1],
        amount0In: vaultIsToken0 ? sdk.PAYER_BALANCE : 0n,
        amount1In: vaultIsToken0 ? 0n : sdk.PAYER_BALANCE,
        maxOracleDistanceChangePercent: 5,
        maxDeviationE6: 10_000,
        deadline: await getDeadline(env),
        salt,
        factoryAddress: env.factory.address,
        dataProviderAddress: env.dataProvider.address,
      });
      const vaultLeg: sdk.LiquidityLegSettlement = {
        kind: "erc4626Asset",
        vault: vault.address,
        asset: asset.address,
        amount: assetIn,
      };
      const usdcLeg: sdk.LiquidityLegSettlement = { kind: "direct", token: env.token1.address };
      const options = {
        params: zapParams,
        liquidityZap: zap.address,
        refundRecipient: user.account.address,
        token0: vaultIsToken0 ? vaultLeg : usdcLeg,
        token1: vaultIsToken0 ? usdcLeg : vaultLeg,
      };

      const strictGas = await env.publicClient.estimateGas({
        account: user.account.address,
        to: zap.address,
        data: sdk.prepareZapInCalldata({ ...options, allowFailure: false }),
      });
      const ethBefore = await env.publicClient.getBalance({ address: user.account.address });
      const hash = await user.sendTransaction({
        to: zap.address,
        data: sdk.prepareZapInCalldata({ ...options, allowFailure }),
        value: parseUnits("1", 18),
        gas: (strictGas * 5n) / 4n,
      });
      const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
      assert.equal(receipt.status, "success");

      const shares = await sdk.getPositionSharesForBins(
        env.publicClient,
        env.dataProvider.address,
        pool,
        user.account.address,
        salt,
        [-2, -1, 0, 1, 2],
      );
      assert.ok(
        shares.every((s) => s.shares > 0n),
        `allowFailure=${allowFailure}`,
      );
      const gas = receipt.gasUsed * receipt.effectiveGasPrice;
      const ethAfter = await env.publicClient.getBalance({ address: user.account.address });
      assert.equal(ethBefore - ethAfter, gas, `ETH must come back (allowFailure=${allowFailure})`);
      assert.equal(await env.publicClient.getBalance({ address: zap.address }), 0n);
    }
  });

  it("zaps single-sided USDC into a (wNVDAx, USDC) pool and unwraps any vault refund to NVDAx", async () => {
    const { viem } = await network.connect("hardhat");
    const { env, user, zap, asset, vault, pool, vaultIsToken0 } = await deployVaultEnv(viem);
    const deadline = await getDeadline(env);

    const usdcIn = parseUnits("100", 6);
    await env.token1.write.mint([user.account.address, usdcIn]);
    await env.token1.write.approve([zap.address, usdcIn], { account: user.account });

    const zapParams = await sdk.buildZapInParams({
      publicClient: env.publicClient,
      pool,
      owner: user.account.address,
      bins: [-2, -1, 0, 1, 2],
      amount0In: vaultIsToken0 ? 0n : usdcIn,
      amount1In: vaultIsToken0 ? usdcIn : 0n,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline,
      salt: 12n,
      factoryAddress: env.factory.address,
      dataProviderAddress: env.dataProvider.address,
    });

    const vaultLeg: sdk.LiquidityLegSettlement = {
      kind: "erc4626Asset",
      vault: vault.address,
      asset: asset.address,
      amount: 0n,
    };
    const usdcLeg: sdk.LiquidityLegSettlement = { kind: "direct", token: env.token1.address };

    const data = sdk.prepareZapInCalldata({
      params: zapParams,
      liquidityZap: zap.address,
      refundRecipient: user.account.address,
      token0: vaultIsToken0 ? vaultLeg : usdcLeg,
      token1: vaultIsToken0 ? usdcLeg : vaultLeg,
    });

    const hash = await user.sendTransaction({ to: zap.address, data });
    await env.publicClient.waitForTransactionReceipt({ hash });

    const shares = await sdk.getPositionSharesForBins(
      env.publicClient,
      env.dataProvider.address,
      pool,
      user.account.address,
      12n,
      [-2, -1, 0, 1, 2],
    );
    assert.ok(shares.every((s) => s.shares > 0n));
    assert.equal(await balanceOf(env, vault.address, zap.address), 0n);
    assert.equal(await balanceOf(env, asset.address, zap.address), 0n);
    assert.equal(await balanceOf(env, env.token1.address, zap.address), 0n);
  });

  it("returns unspent wrapped input when a single-hop exact-in swap fills partially", async () => {
    const { viem } = await network.connect("hardhat");
    const { env, user, asset, vault, pool, vaultIsToken0 } = await deployVaultEnv(viem);
    const deadline = await getDeadline(env);

    // Far more than the pool's liquidity, so the swap stops when the liquidity runs out.
    const assetIn = parseUnits("1000000", 18);
    await asset.write.mint([user.account.address, assetIn]);
    await asset.write.approve([env.simpleRouter.address, assetIn], { account: user.account });

    const data = sdk.prepareExactInputSingleSwapCalldata({
      params: {
        pool,
        tokenIn: vault.address,
        tokenOut: env.token1.address,
        zeroForOne: vaultIsToken0,
        amountIn: 0n,
        amountOutMinimum: 1n,
        recipient: user.account.address,
        deadline,
        priceLimitX64: vaultIsToken0 ? 0n : sdk.MAX_UINT128,
      },
      simpleRouter: env.simpleRouter.address,
      input: { kind: "erc4626Asset", asset: asset.address, amount: assetIn },
    });

    const usdcBefore = await balanceOf(env, env.token1.address, user.account.address);
    const ethBefore = await env.publicClient.getBalance({ address: user.account.address });
    // ETH attached by mistake must come back too.
    const hash = await user.sendTransaction({
      to: env.simpleRouter.address,
      data,
      value: parseUnits("1", 18),
    });
    const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
    const gas = receipt.gasUsed * receipt.effectiveGasPrice;
    assert.equal(
      ethBefore - (await env.publicClient.getBalance({ address: user.account.address })),
      gas,
    );
    assert.equal(await env.publicClient.getBalance({ address: env.simpleRouter.address }), 0n);

    assert.ok((await balanceOf(env, env.token1.address, user.account.address)) > usdcBefore);
    const assetReturned = await balanceOf(env, asset.address, user.account.address);
    assert.ok(assetReturned > 0n, "partial fill should return unspent underlying");
    assert.ok(assetReturned < assetIn);
    assert.equal(await balanceOf(env, vault.address, env.simpleRouter.address), 0n);
    assert.equal(await balanceOf(env, asset.address, env.simpleRouter.address), 0n);
  });

  it("returns unspent ETH when a nativeErc4626Asset exact-in swap fills partially", async () => {
    const { viem } = await network.connect("hardhat");
    const [deployer, user] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);

    const wethVault = await viem.deployContract("MockERC4626", [env.weth.address]);
    const seed = parseUnits("1000", 18);
    await env.weth.write.deposit({ value: seed });
    await env.weth.write.approve([wethVault.address, seed]);
    await wethVault.write.deposit([seed, deployer.account.address]);

    const oracle = await deployOracleForPair(viem, wethVault.address, env.token1.address);
    const pool = await createPoolForPair(
      env,
      deployer,
      wethVault.address,
      env.token1.address,
      oracle,
      VAULT_POOL_SALT,
    );
    await wethVault.write.approve([env.liquidityAdder.address, seed]);
    await seedPoolLiquidity(env, deployer, pool, wethVault.address, env.token1.address, 0n, {
      deltas: STOP_LOSS_LIQUIDITY_DELTAS,
      extraTokens: [
        {
          address: wethVault.address,
          decimals: 18,
          write: { mint: async () => {}, approve: wethVault.write.approve },
        },
      ],
    });
    const immutables = await sdk.getPoolImmutables(env.publicClient, env.factory.address, pool);
    const vaultIsToken0 = isAddressEqual(immutables.token0, wethVault.address);

    const ethIn = parseUnits("5000", 18);
    const data = sdk.prepareExactInputSingleSwapCalldata({
      params: {
        pool,
        tokenIn: wethVault.address,
        tokenOut: env.token1.address,
        zeroForOne: vaultIsToken0,
        amountIn: 0n,
        amountOutMinimum: 1n,
        recipient: user.account.address,
        deadline: await getDeadline(env),
        priceLimitX64: vaultIsToken0 ? 0n : sdk.MAX_UINT128,
      },
      simpleRouter: env.simpleRouter.address,
      input: { kind: "nativeErc4626Asset" },
      wrappedNative: env.weth.address,
    });

    const ethBefore = await env.publicClient.getBalance({ address: user.account.address });
    const hash = await user.sendTransaction({
      to: env.simpleRouter.address,
      data,
      value: ethIn,
    });
    const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
    const gas = receipt.gasUsed * receipt.effectiveGasPrice;
    const ethSpent =
      ethBefore - (await env.publicClient.getBalance({ address: user.account.address })) - gas;

    assert.ok(ethSpent > 0n);
    assert.ok(ethSpent < ethIn, "partial fill should refund unspent ETH");
    assert.equal(await balanceOf(env, wethVault.address, env.simpleRouter.address), 0n);
    assert.equal(await balanceOf(env, env.weth.address, env.simpleRouter.address), 0n);
    assert.equal(await env.publicClient.getBalance({ address: env.simpleRouter.address }), 0n);
  });

  it("keeps unspent input away from the output recipient when the output vault wraps the input vault", async () => {
    const { viem } = await network.connect("hardhat");
    const [deployer, payer, recipient] = await viem.getWalletClients();
    const env = await deployMetricTestEnv(viem, deployer);

    // Nested vaults: the output vault's underlying is the input vault's share token.
    const asset = await viem.deployContract("MockERC20", ["Asset", "AST", 18]);
    const innerVault = await viem.deployContract("MockERC4626", [asset.address]);
    const outerVault = await viem.deployContract("MockERC4626", [innerVault.address]);
    const seed = parseUnits("1000000", 18);
    await asset.write.mint([deployer.account.address, seed]);
    await asset.write.approve([innerVault.address, seed]);
    await innerVault.write.deposit([seed, deployer.account.address]);
    await innerVault.write.approve([outerVault.address, seed / 2n]);
    await outerVault.write.deposit([seed / 2n, deployer.account.address]);

    const oracle = await deployOracleForPair(viem, innerVault.address, outerVault.address);
    const pool = await createPoolForPair(
      env,
      deployer,
      innerVault.address,
      outerVault.address,
      oracle,
      VAULT_POOL_SALT,
    );
    await innerVault.write.approve([env.liquidityAdder.address, seed]);
    await outerVault.write.approve([env.liquidityAdder.address, seed]);
    const noMint = async () => {};
    await seedPoolLiquidity(env, deployer, pool, innerVault.address, outerVault.address, 0n, {
      deltas: STOP_LOSS_LIQUIDITY_DELTAS,
      extraTokens: [
        {
          address: innerVault.address,
          decimals: 18,
          write: { mint: noMint, approve: innerVault.write.approve },
        },
        {
          address: outerVault.address,
          decimals: 18,
          write: { mint: noMint, approve: outerVault.write.approve },
        },
      ],
    });
    const immutables = await sdk.getPoolImmutables(env.publicClient, env.factory.address, pool);
    const innerIsToken0 = isAddressEqual(immutables.token0, innerVault.address);

    // Far more than the pool's liquidity, so the swap fills partially and input is left over.
    const assetIn = parseUnits("100000", 18);
    await asset.write.mint([payer.account.address, assetIn]);
    await asset.write.approve([env.simpleRouter.address, assetIn], { account: payer.account });

    const data = sdk.prepareExactInputSingleSwapCalldata({
      params: {
        pool,
        tokenIn: innerVault.address,
        tokenOut: outerVault.address,
        zeroForOne: innerIsToken0,
        amountIn: 0n,
        amountOutMinimum: 1n,
        recipient: recipient.account.address,
        deadline: await getDeadline(env),
        priceLimitX64: innerIsToken0 ? 0n : sdk.MAX_UINT128,
      },
      simpleRouter: env.simpleRouter.address,
      refundRecipient: payer.account.address,
      input: { kind: "erc4626Asset", asset: asset.address, amount: assetIn },
      output: { kind: "erc4626Asset", asset: innerVault.address, amountOutMinimum: 1n },
    });
    const hash = await payer.sendTransaction({ to: env.simpleRouter.address, data });
    await env.publicClient.waitForTransactionReceipt({ hash });

    const received = await balanceOf(env, innerVault.address, recipient.account.address);
    const refunded = await balanceOf(env, asset.address, payer.account.address);
    assert.ok(received > 0n, "recipient gets the redeemed output");
    assert.ok(refunded > 0n, "payer gets the unspent input back");
    // The output is redeemed output-vault shares only, so it is worth far less than the input.
    assert.ok(received < assetIn / 2n, "unspent input must not be swept to the recipient");
    assert.equal(await balanceOf(env, asset.address, recipient.account.address), 0n);
    for (const token of [asset.address, innerVault.address, outerVault.address]) {
      assert.equal(await balanceOf(env, token, env.simpleRouter.address), 0n);
    }
  });
});
