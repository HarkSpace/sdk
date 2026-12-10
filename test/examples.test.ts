/**
 * Runs every docs example in examples/ against a locally deployed protocol, so the
 * snippets synced into README.md and HOW_TO.md are known to work.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import {
  encodeFunctionData,
  getAddress,
  numberToHex,
  parseUnits,
  type Address,
  type Hash,
} from "viem";
import * as sdk from "../src/index.js";
import { addLiquidityExactShares } from "../examples/addLiquidityExactShares.js";
import { addLiquidityNativeEth } from "../examples/addLiquidityNativeEth.js";
import { addLiquidityWeighted } from "../examples/addLiquidityWeighted.js";
import { createPool } from "../examples/createPool.js";
import { quoteLive } from "../examples/quoteLive.js";
import { readPool } from "../examples/readPool.js";
import { registerPoolWithOracle } from "../examples/registerPool.js";
import { removeLiquidity } from "../examples/removeLiquidity.js";
import { swapFromRoute } from "../examples/swapFromRoute.js";
import { swapMultihop } from "../examples/swapMultihop.js";
import { swapEthForToken, swapTokenForEth } from "../examples/swapNativeEth.js";
import { swapSingleHop } from "../examples/swapSingleHop.js";
import { swapWithExternalFallback } from "../examples/swapWithExternalFallback.js";
import { getStopLossStatus } from "../examples/stopLossStatus.js";
import { zapLiquidity } from "../examples/zapLiquidity.js";
import { getPoolAddressFromCreateReceipt } from "./shared/getPoolAddressFromCreateReceipt.js";
import {
  PATH_SWAP_LIQUIDITY_DELTAS,
  createPoolForPair,
  deployOracleForPair,
  seedPoolLiquidity,
} from "./shared/poolLiquidity.js";
import { deployRegistrationMocks } from "./shared/registrationMocks.js";
import {
  approveTokensForSimpleRouter,
  createPoolViaFactory,
  deployLinkedLiquidityZap,
  deployMetricTestEnv,
  type MetricTestEnv,
} from "./shared/testEnv.js";

const SWAP_AMOUNT_IN = parseUnits("0.001", 18);
const POSITION_SALT = 1n;
const SEEDED_BINS = PATH_SWAP_LIQUIDITY_DELTAS.binIdxs.map(Number);
const BIN_LENGTH_E6 = 10_000;

type RouteFixturePools = {
  pool: Address;
  poolA: Address;
  poolB: Address;
  intermediateToken: Address;
};

async function buildRouteResponseFromLiveQuotes(
  env: MetricTestEnv,
  hops: { pool: Address; tokenIn: Address; tokenOut: Address }[],
  amountIn: bigint,
): Promise<sdk.RouteResponse> {
  const legs: sdk.RouteLegResponse[] = [];
  let legAmountIn = amountIn;
  for (const hop of hops) {
    const { amountOut } = await sdk.quoteLiveExactInSingle({
      publicClient: env.publicClient,
      ...hop,
      recipient: env.deployer.account.address,
      amountIn: legAmountIn,
      quoterAddress: env.quoter.address,
    });
    legs.push({
      tradeType: "exact_in",
      poolAddress: hop.pool,
      pair: "TEST",
      zeroForOne: true,
      tokenIn: hop.tokenIn,
      tokenOut: hop.tokenOut,
      amountIn: legAmountIn.toString(),
      amountOut: amountOut.toString(),
      effectivePriceX64: "0",
      priceImpactE6: "0",
      priceLimitX64: "0",
    });
    legAmountIn = amountOut;
  }
  const totals = {
    tradeType: "exact_in" as const,
    amountIn: amountIn.toString(),
    amountOut: legAmountIn.toString(),
    effectivePriceX64: "0",
  };
  return {
    ...totals,
    tokenIn: hops[0]!.tokenIn,
    tokenOut: hops[hops.length - 1]!.tokenOut,
    priceImpactBestRoute: "0",
    candidatesConsidered: 1,
    routes: [
      { ...totals, routeType: legs.length === 1 ? "direct" : "one_hop", priceImpactE6: "0", legs },
    ],
  };
}

function localChainAddresses(env: MetricTestEnv): sdk.ChainAddresses {
  return {
    ...sdk.getAddressesOrThrow(sdk.ChainId.ETHEREUM),
    factory: env.factory.address,
    poolDeployer: env.poolDeployer.address,
    liquidityAdder: env.liquidityAdder.address,
    dataProvider: env.dataProvider.address,
    simpleRouter: env.simpleRouter.address,
    quoter: env.quoter.address,
    wrappedNative: env.weth.address,
  };
}

async function waitForSuccess(env: MetricTestEnv, hash: Hash) {
  const receipt = await env.publicClient.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, "success");
  return receipt;
}

function assertTokensAndDefaultBinRange(
  env: MetricTestEnv,
  immutables: { token0: Address; token1: Address; lowestBin: number; highestBin: number },
) {
  assert.deepEqual(
    [immutables.token0, immutables.token1, immutables.lowestBin, immutables.highestBin],
    [getAddress(env.token0.address), getAddress(env.token1.address), -10, 9],
  );
}

describe("docs examples", async () => {
  const { viem, networkHelpers } = await network.connect("hardhat");
  const [walletClient] = await viem.getWalletClients();
  const owner = walletClient.account.address;

  async function poolWithLiquidity() {
    const env = await deployMetricTestEnv(viem, walletClient);
    const pool = await createPoolViaFactory(env, walletClient);
    await seedPoolLiquidity(
      env,
      walletClient,
      pool,
      env.token0.address,
      env.token1.address,
      POSITION_SALT,
      { deltas: PATH_SWAP_LIQUIDITY_DELTAS },
    );
    return { env, pool, addresses: localChainAddresses(env) };
  }

  async function directPoolAndTwoHopPath() {
    const { env, pool, addresses } = await poolWithLiquidity();
    const intermediate = await viem.deployContract("MockERC20", ["Token 2", "TKN2", 18]);
    const extraTokens = [
      { address: intermediate.address, write: intermediate.write, decimals: 18 },
    ];
    const createPathPool = async (
      tokenA: Address,
      tokenB: Address,
      poolAndPositionSalt: bigint,
    ) => {
      const oracle = await deployOracleForPair(viem, tokenA, tokenB);
      const pathPool = await createPoolForPair(
        env,
        walletClient,
        tokenA,
        tokenB,
        oracle,
        numberToHex(poolAndPositionSalt, { size: 32 }),
      );
      await seedPoolLiquidity(env, walletClient, pathPool, tokenA, tokenB, poolAndPositionSalt, {
        extraTokens,
      });
      return pathPool;
    };
    const poolA = await createPathPool(env.token0.address, intermediate.address, 0xan);
    const poolB = await createPathPool(intermediate.address, env.token1.address, 0xbn);
    await approveTokensForSimpleRouter(env, walletClient, parseUnits("1", 18), 0n);
    return {
      env,
      addresses,
      pools: { pool, poolA, poolB, intermediateToken: intermediate.address as Address },
    };
  }

  async function wethPoolWithLiquidity() {
    const env = await deployMetricTestEnv(viem, walletClient);
    const weth = env.weth.address;
    const pairedToken = env.token1;
    const oracle = await deployOracleForPair(viem, weth, pairedToken.address);
    const pool = await createPoolForPair(
      env,
      walletClient,
      weth,
      pairedToken.address,
      oracle,
      numberToHex(POSITION_SALT, { size: 32 }),
    );
    await seedPoolLiquidity(env, walletClient, pool, weth, pairedToken.address, POSITION_SALT);
    await pairedToken.write.mint([owner, parseUnits("1", 6)]);
    await approveTokensForSimpleRouter(env, walletClient, 0n, parseUnits("1", 6));
    return { env, pool, pairedToken, addresses: localChainAddresses(env) };
  }

  async function fundedEmptyPool(binsPerSide: number) {
    const env = await deployMetricTestEnv(viem, walletClient);
    const pool = await createPoolViaFactory(env, walletClient, {
      nonNegativeBins: sdk.createUniformBins(binsPerSide, BIN_LENGTH_E6),
      negativeBins: sdk.createUniformBins(binsPerSide, BIN_LENGTH_E6),
    });
    const balance0 = parseUnits("10", 18);
    const balance1 = parseUnits("10", 6);
    await env.token0.write.mint([owner, balance0]);
    await env.token1.write.mint([owner, balance1]);
    return { env, pool, addresses: localChainAddresses(env), balance0, balance1 };
  }

  async function getPositionShares(
    env: MetricTestEnv,
    pool: Address,
    salt: bigint,
    bins: number[],
  ) {
    return Promise.all(
      bins.map((bin) =>
        sdk.getPositionBinSharesFromDataProvider(
          env.publicClient,
          env.dataProvider.address,
          pool,
          owner,
          salt,
          bin,
        ),
      ),
    );
  }

  async function assertPositionHasShares(
    env: MetricTestEnv,
    pool: Address,
    salt: bigint,
    bins: number[],
  ) {
    const shares = await getPositionShares(env, pool, salt, bins);
    assert.ok(shares.every((binShares) => binShares > 0n));
  }

  async function assertToken1ReceivedAtLeast(
    env: MetricTestEnv,
    balanceBefore: bigint,
    amountOutMinimum: bigint,
  ) {
    const received = (await env.token1.read.balanceOf([owner])) - balanceBefore;
    assert.ok(amountOutMinimum > 0n);
    assert.ok(received >= amountOutMinimum);
  }

  describe("swaps", () => {
    it("swaps a single hop", async () => {
      const { env, pool, addresses } = await networkHelpers.loadFixture(poolWithLiquidity);
      const amountIn = parseUnits("0.0001", 18);
      await env.token0.write.mint([owner, amountIn]);
      const balanceBefore = await env.token1.read.balanceOf([owner]);

      const { hash, amountOutMinimum } = await swapSingleHop({
        publicClient: env.publicClient,
        walletClient,
        addresses,
        pool,
        tokenIn: env.token0.address,
        tokenOut: env.token1.address,
        amountIn,
      });

      await waitForSuccess(env, hash);
      await assertToken1ReceivedAtLeast(env, balanceBefore, amountOutMinimum);
    });

    it("swaps along a two-pool path", async () => {
      const { env, addresses, pools } = await networkHelpers.loadFixture(directPoolAndTwoHopPath);
      const balanceBefore = await env.token1.read.balanceOf([owner]);

      const { hash, amountOutMinimum } = await swapMultihop({
        publicClient: env.publicClient,
        walletClient,
        addresses,
        tokenIn: env.token0.address,
        tokenOut: env.token1.address,
        poolA: pools.poolA,
        poolB: pools.poolB,
        amountIn: SWAP_AMOUNT_IN,
      });

      await waitForSuccess(env, hash);
      await assertToken1ReceivedAtLeast(env, balanceBefore, amountOutMinimum);
    });

    it("pays a swap in native ETH", async () => {
      const { env, pool, pairedToken, addresses } =
        await networkHelpers.loadFixture(wethPoolWithLiquidity);
      const balanceBefore = await pairedToken.read.balanceOf([owner]);

      const { hash, amountOutMinimum } = await swapEthForToken({
        publicClient: env.publicClient,
        walletClient,
        addresses,
        pool,
        token: pairedToken.address,
        amountIn: SWAP_AMOUNT_IN,
      });

      await waitForSuccess(env, hash);
      await assertToken1ReceivedAtLeast(env, balanceBefore, amountOutMinimum);
    });

    it("receives native ETH from a swap", async () => {
      const { env, pool, pairedToken, addresses } =
        await networkHelpers.loadFixture(wethPoolWithLiquidity);
      const ethBefore = await env.publicClient.getBalance({ address: owner });

      const { hash, amountOutMinimum } = await swapTokenForEth({
        publicClient: env.publicClient,
        walletClient,
        addresses,
        pool,
        token: pairedToken.address,
        amountIn: parseUnits("0.001", 6),
      });

      const receipt = await waitForSuccess(env, hash);
      const gasCost = receipt.gasUsed * receipt.effectiveGasPrice;
      const ethReceived =
        (await env.publicClient.getBalance({ address: owner })) - ethBefore + gasCost;
      assert.ok(amountOutMinimum > 0n);
      assert.ok(ethReceived >= amountOutMinimum);
    });

    for (const { kind, getHops } of [
      {
        kind: "single",
        getHops: (env: MetricTestEnv, pools: RouteFixturePools) => [
          { pool: pools.pool, tokenIn: env.token0.address, tokenOut: env.token1.address },
        ],
      },
      {
        kind: "multihop",
        getHops: (env: MetricTestEnv, pools: RouteFixturePools) => [
          { pool: pools.poolA, tokenIn: env.token0.address, tokenOut: pools.intermediateToken },
          { pool: pools.poolB, tokenIn: pools.intermediateToken, tokenOut: env.token1.address },
        ],
      },
    ] as const) {
      it(`swaps a ${kind} route from the route API`, async (t) => {
        const { env, addresses, pools } = await networkHelpers.loadFixture(directPoolAndTwoHopPath);
        const chainId = env.publicClient.chain.id;
        const route = await buildRouteResponseFromLiveQuotes(
          env,
          getHops(env, pools),
          SWAP_AMOUNT_IN,
        );
        const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json(route));
        const balanceBefore = await env.token1.read.balanceOf([owner]);

        const result = await swapFromRoute({
          publicClient: env.publicClient,
          walletClient,
          addresses,
          routeApiBase: "https://route-api.test",
          chainId,
          tokenIn: env.token0.address,
          tokenOut: env.token1.address,
          amountIn: SWAP_AMOUNT_IN,
        });

        const [url, init] = fetchMock.mock.calls[0]!.arguments as [string, RequestInit];
        assert.equal(url, `https://route-api.test/public/v1/evm/${chainId}/route`);
        assert.deepEqual(JSON.parse(init.body as string), {
          tokenIn: env.token0.address,
          tokenOut: env.token1.address,
          amountIn: SWAP_AMOUNT_IN.toString(),
          maxRoutes: 1,
        });
        await waitForSuccess(env, result.hash);
        assert.equal(result.kind, kind);
        await assertToken1ReceivedAtLeast(env, balanceBefore, result.amountOutMinimum);
      });
    }

    for (const { name, poolCanFill } of [
      { name: "keeps the pool swap when it succeeds", poolCanFill: true },
      { name: "falls back to the external router when the pool swap fails", poolCanFill: false },
    ]) {
      it(`external swap fallback ${name}`, async () => {
        const { env, pool, addresses } = await networkHelpers.loadFixture(poolWithLiquidity);
        const executor = await viem.deployContract("ExternalSwapExecutor", [
          env.simpleRouter.address,
        ]);
        const externalRouter = await viem.deployContract("MockExternalSwapTarget", []);
        await env.token0.write.mint([owner, SWAP_AMOUNT_IN]);
        await env.token0.write.approve([env.simpleRouter.address, SWAP_AMOUNT_IN]);
        const quoted = await sdk.buildExactInputSingleParams({
          publicClient: env.publicClient,
          pool,
          tokenIn: env.token0.address,
          tokenOut: env.token1.address,
          recipient: owner,
          amountIn: SWAP_AMOUNT_IN,
          slippagePercent: 0.5,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
          quoterAddress: env.quoter.address,
        });
        const unfillableMinimum = quoted.amountOutMinimum * 2n;
        const params = poolCanFill ? quoted : { ...quoted, amountOutMinimum: unfillableMinimum };
        await env.token1.write.mint([externalRouter.address, params.amountOutMinimum]);
        const balanceBefore = await env.token1.read.balanceOf([owner]);

        const hash = await swapWithExternalFallback({
          walletClient,
          addresses: { ...addresses, externalSwapExecutor: executor.address },
          params,
          externalRouter: externalRouter.address,
          externalRouterCalldata: encodeFunctionData({
            abi: externalRouter.abi,
            functionName: "swap",
            args: [env.token0.address, env.token1.address, SWAP_AMOUNT_IN, params.amountOutMinimum],
          }),
        });

        await waitForSuccess(env, hash);
        await assertToken1ReceivedAtLeast(env, balanceBefore, params.amountOutMinimum);
        assert.equal(
          await env.token1.read.balanceOf([externalRouter.address]),
          poolCanFill ? params.amountOutMinimum : 0n,
        );
      });
    }
  });

  describe("quotes", () => {
    it("quotes a single pool and a two-pool path", async () => {
      const { env, addresses, pools } = await networkHelpers.loadFixture(directPoolAndTwoHopPath);
      const amountIn = parseUnits("0.000002", 18);

      const { singlePoolQuote, pathQuote } = await quoteLive({
        publicClient: env.publicClient,
        addresses,
        recipient: owner,
        tokenIn: env.token0.address,
        tokenOut: env.token1.address,
        ...pools,
        amountIn,
      });

      assert.equal(singlePoolQuote.amountIn, amountIn);
      assert.equal(pathQuote.amountIn, amountIn);
      assert.ok(singlePoolQuote.amountOut > 0n);
      assert.ok(pathQuote.amountOut > 0n);
    });
  });

  describe("liquidity", () => {
    for (const { name, binsPerSide, expectedBins } of [
      { name: "a pool wider than the shape", binsPerSide: 10, expectedBins: [-2, -1, 0, 1, 2] },
      { name: "a pool with bin range [-1, 0]", binsPerSide: 1, expectedBins: [-1, 0] },
    ]) {
      it(`adds weighted liquidity on ${name}`, async () => {
        const { env, pool, addresses, balance0, balance1 } = await fundedEmptyPool(binsPerSide);

        const { hash, bins, salt } = await addLiquidityWeighted({
          publicClient: env.publicClient,
          walletClient,
          addresses,
          pool,
          maxAmountToken0: balance0,
          maxAmountToken1: balance1,
        });

        await waitForSuccess(env, hash);
        assert.deepEqual(bins, expectedBins);
        await assertPositionHasShares(env, pool, salt, bins);
      });
    }

    it("adds exact-shares liquidity on a pool with bin range [-1, 0]", async () => {
      const { env, pool, addresses } = await fundedEmptyPool(1);

      const { hash, salt, bins } = await addLiquidityExactShares({
        publicClient: env.publicClient,
        walletClient,
        addresses,
        pool,
        amountPerBin: parseUnits("1", 18),
        currentPrice: 1,
      });

      await waitForSuccess(env, hash);
      assert.deepEqual(bins, [-1, 0]);
      await assertPositionHasShares(env, pool, salt, bins);
    });

    it("adds liquidity paying the WETH leg in native ETH", async () => {
      const { env, pool, pairedToken, addresses } =
        await networkHelpers.loadFixture(wethPoolWithLiquidity);
      const pairedTokenAmount = parseUnits("1000", 6);
      await pairedToken.write.mint([owner, pairedTokenAmount]);
      await pairedToken.write.approve([addresses.liquidityAdder, pairedTokenAmount]);
      const wethBefore = await env.weth.read.balanceOf([owner]);

      const { hash, salt, bins } = await addLiquidityNativeEth({
        publicClient: env.publicClient,
        walletClient,
        addresses,
        pool,
        amountPerBin: parseUnits("0.01", 18),
        currentPrice: 1,
      });

      await waitForSuccess(env, hash);
      assert.equal(await env.weth.read.balanceOf([owner]), wethBefore);
      await assertPositionHasShares(env, pool, salt, bins);
    });

    it("removes a whole position", async () => {
      const { env, pool, addresses } = await networkHelpers.loadFixture(poolWithLiquidity);
      const token0Before = await env.token0.read.balanceOf([owner]);
      const token1Before = await env.token1.read.balanceOf([owner]);

      const hash = await removeLiquidity({
        publicClient: env.publicClient,
        walletClient,
        addresses,
        pool,
        positionSalt: POSITION_SALT,
      });

      await waitForSuccess(env, hash);
      assert.ok((await env.token0.read.balanceOf([owner])) > token0Before);
      assert.ok((await env.token1.read.balanceOf([owner])) > token1Before);
      const shares = await getPositionShares(env, pool, POSITION_SALT, SEEDED_BINS);
      assert.ok(shares.every((binShares) => binShares === 0n));
    });
  });

  describe("pool creation, reads and oracle", () => {
    it("creates a pool", async () => {
      const env = await deployMetricTestEnv(viem, walletClient);

      const hash = await createPool({
        walletClient,
        addresses: localChainAddresses(env),
        token0: env.token0.address,
        token1: env.token1.address,
        token0Decimals: 18,
        token1Decimals: 6,
        token0PriceUsd: 1,
        token1PriceUsd: 1,
        priceProvider: env.priceProvider.address,
      });

      const receipt = await waitForSuccess(env, hash);
      const pool = getPoolAddressFromCreateReceipt(receipt.logs);
      assertTokensAndDefaultBinRange(
        env,
        await sdk.getPoolImmutables(env.publicClient, env.factory.address, pool),
      );
    });

    it("reads pool immutables and state", async () => {
      const { env, pool, addresses } = await networkHelpers.loadFixture(poolWithLiquidity);

      const { immutables, state } = await readPool({
        publicClient: env.publicClient,
        addresses,
        pool,
      });

      assertTokensAndDefaultBinRange(env, immutables);
      assert.ok(state.totalScaledToken0InBins > 0n);
      assert.ok(state.totalScaledToken1InBins > 0n);
    });

    it("reads oracle stop-loss status", async () => {
      const env = await deployMetricTestEnv(viem, walletClient);
      const stopLoss = await viem.deployContract("OracleValueStopLossExtension", [
        env.factory.address,
      ]);
      const pool = await createPoolViaFactory(env, walletClient, {
        extensions: [stopLoss.address],
        extensionOrders: sdk.buildExtensionOrders({ afterSwap: [1] }),
        extensionInitData: [
          sdk.encodeOracleStopLossInitData({
            drawdownE6: 100_000,
            decayPerSecondE18: 0n,
            timelockSeconds: 0,
          }),
        ],
      });
      await seedPoolLiquidity(
        env,
        walletClient,
        pool,
        env.token0.address,
        env.token1.address,
        POSITION_SALT,
        { deltas: PATH_SWAP_LIQUIDITY_DELTAS },
      );
      const addresses = localChainAddresses(env);

      const status = await getStopLossStatus({
        publicClient: env.publicClient,
        addresses: {
          ...addresses,
          extensions: { ...addresses.extensions, oracleValueStopLossExtension: stopLoss.address },
        },
        pool,
      });

      assert.equal(status.enabled, true);
      assert.equal(status.isAnyBinStopLossBreached, false);
    });

    it("registers a pool with its providers oracle", async () => {
      const env = await deployMetricTestEnv(viem, walletClient);
      const pool = "0x2222222222222222222222222222222222222222";
      const feedId = numberToHex(0xabn, { size: 32 });
      const { oracle, factory } = await deployRegistrationMocks(
        viem,
        pool,
        parseUnits("0.001", 18),
      );

      await registerPoolWithOracle({
        publicClient: env.publicClient,
        walletClient,
        addresses: { ...localChainAddresses(env), factory: factory.address },
        oracleAddress: oracle.address,
        feedId,
        pool,
      });

      assert.equal(
        await sdk.isPoolRegistered(env.publicClient, oracle.address, feedId, pool),
        true,
      );
    });

    it("zaps single-sided token0 liquidity via MetricOmmPoolLiquidityZap", async () => {
      const { viem: hardhatViem } = await network.connect("hardhat");
      const [zapDeployer, zapLp] = await hardhatViem.getWalletClients();
      const env = await deployMetricTestEnv(hardhatViem, zapDeployer);
      const zap = await deployLinkedLiquidityZap(
        hardhatViem,
        env.factory.address,
        env.weth.address,
      );
      const pool = await createPoolViaFactory(env, zapDeployer);
      await seedPoolLiquidity(
        env,
        zapDeployer,
        pool,
        env.token0.address,
        env.token1.address,
        POSITION_SALT,
        { deltas: PATH_SWAP_LIQUIDITY_DELTAS },
      );

      const amount0In = parseUnits("10", 18);
      await env.token0.write.mint([zapLp.account.address, amount0In]);
      const block = await env.publicClient.getBlock();

      const { hash, estimate, preview, salt } = await zapLiquidity({
        publicClient: env.publicClient,
        walletClient: zapLp,
        addresses: localChainAddresses(env),
        liquidityZap: zap.address,
        pool,
        token0: env.token0.address,
        amount0In,
        bins: SEEDED_BINS,
        weights: [1, 2, 3, 2, 1],
        deadline: block.timestamp + 3_600n,
        salt: 9n,
      });

      await waitForSuccess(env, hash);
      assert.equal(estimate.swapNeeded, true);
      assert.equal(estimate.zeroForOne, true);
      assert.ok(preview.amount0Deposited > 0n && preview.amount1Deposited > 0n);

      const shares = await sdk.getPositionSharesForBins(
        env.publicClient,
        env.dataProvider.address,
        pool,
        zapLp.account.address,
        salt,
        SEEDED_BINS,
      );
      assert.deepEqual(
        shares.map((s) => s.shares),
        [...preview.shares],
      );
    });
  });
});
