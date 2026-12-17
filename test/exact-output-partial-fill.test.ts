import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { parseUnits, type Address, type PublicClient } from "viem";
import * as sdk from "../src/index.js";
import { PATH_SWAP_LIQUIDITY_DELTAS, seedPoolLiquidity } from "./shared/poolLiquidity.js";
import { createPoolViaFactory, deployMetricTestEnv } from "./shared/testEnv.js";

const TOKEN_A: Address = "0x0000000000000000000000000000000000000001";
const TOKEN_B: Address = "0x0000000000000000000000000000000000000002";
const TOKEN_C: Address = "0x0000000000000000000000000000000000000003";
const POOL_AB: Address = "0x00000000000000000000000000000000000000aa";
const POOL_BC: Address = "0x00000000000000000000000000000000000000bb";
const QUOTER: Address = "0x00000000000000000000000000000000000000cc";
const RECIPIENT: Address = "0x00000000000000000000000000000000000000dd";

function exactOutputMismatchPattern(quoted: bigint, requested: bigint): RegExp {
  return new RegExp(
    `Quoted amountOut \\(${quoted}\\) does not match requested amountOut \\(${requested}\\); exact-output swaps require an exact fill`,
  );
}

function mockQuoteClient(simulatedResult: readonly [bigint, bigint]): PublicClient {
  const pools: Record<string, { token0: Address; token1: Address }> = {
    [POOL_AB.toLowerCase()]: { token0: TOKEN_A, token1: TOKEN_B },
    [POOL_BC.toLowerCase()]: { token0: TOKEN_B, token1: TOKEN_C },
  };
  return {
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
      assert.equal(functionName, "getImmutables");
      const imm = pools[address.toLowerCase()];
      assert.ok(imm, `unexpected pool ${address}`);
      return imm;
    },
    simulateContract: async () => ({ result: simulatedResult }),
  } as unknown as PublicClient;
}

describe("exact-output partial fill handling", async () => {
  const { viem, networkHelpers } = await network.connect("hardhat");
  const [walletClient] = await viem.getWalletClients();

  async function shallowPoolFixture() {
    const env = await deployMetricTestEnv(viem, walletClient);
    const pool = await createPoolViaFactory(env, walletClient);
    await seedPoolLiquidity(env, walletClient, pool, env.token0.address, env.token1.address, 1n, {
      deltas: PATH_SWAP_LIQUIDITY_DELTAS,
    });
    const baseQuote = {
      publicClient: env.publicClient,
      pool,
      tokenIn: env.token0.address,
      tokenOut: env.token1.address,
      recipient: walletClient.account.address,
      quoterAddress: env.quoter.address,
    };
    const deadline = (await env.publicClient.getBlock()).timestamp + 1200n;
    return { env, baseQuote, deadline };
  }

  it("returns partial fills from single-hop exact-output quotes on shallow depth while buildExactOutputSingleParams throws", async () => {
    const { env, baseQuote, deadline } = await networkHelpers.loadFixture(shallowPoolFixture);
    const requestedOut = parseUnits("1000000", 6);

    const liveQuote = await sdk.quoteLiveExactOutSingle({
      ...baseQuote,
      amountOut: requestedOut,
    });
    assert.ok(liveQuote.amountOut > 0n);
    assert.ok(liveQuote.amountOut < requestedOut);

    const [bidPriceX64, askPriceX64, referencePriceX64] = await env.priceProvider.read.getQuote();
    const hypotheticalQuote = await sdk.quoteHypotheticalExactOutputSingle({
      ...baseQuote,
      amountOut: requestedOut,
      bidPriceX64,
      askPriceX64,
      referencePriceX64,
    });
    assert.equal(hypotheticalQuote.amountOut, liveQuote.amountOut);

    await assert.rejects(
      sdk.buildExactOutputSingleParams({
        ...baseQuote,
        amountOut: requestedOut,
        slippagePercent: 0.5,
        deadline,
      }),
      exactOutputMismatchPattern(liveQuote.amountOut, requestedOut),
    );
  });

  it("throws from buildExactOutputSingleParams when priceLimitX64 caps the fill below depth", async () => {
    const { env, baseQuote, deadline } = await networkHelpers.loadFixture(shallowPoolFixture);
    const maxDepth = await sdk.quoteLiveExactOutSingle({
      ...baseQuote,
      amountOut: parseUnits("1000000", 6),
    });
    const [bidPriceX64] = await env.priceProvider.read.getQuote();
    const tightPriceLimitX64 = (bidPriceX64 * 995n) / 1000n;
    const requestedOut = maxDepth.amountOut;

    const cappedQuote = await sdk.quoteLiveExactOutSingle({
      ...baseQuote,
      amountOut: requestedOut,
      priceLimitX64: tightPriceLimitX64,
    });
    assert.ok(cappedQuote.amountOut > 0n);
    assert.ok(cappedQuote.amountOut < requestedOut);

    await assert.rejects(
      sdk.buildExactOutputSingleParams({
        ...baseQuote,
        amountOut: requestedOut,
        priceLimitX64: tightPriceLimitX64,
        slippagePercent: 0.5,
        deadline,
      }),
      exactOutputMismatchPattern(cappedQuote.amountOut, requestedOut),
    );
  });

  it("keeps buildExactInputSingleParams succeeding on a partial fill", async () => {
    const { baseQuote, deadline } = await networkHelpers.loadFixture(shallowPoolFixture);
    const requestedIn = parseUnits("1000000", 18);

    const quote = await sdk.quoteLiveExactInSingle({
      ...baseQuote,
      amountIn: requestedIn,
    });
    assert.ok(quote.amountIn > 0n);
    assert.ok(quote.amountIn < requestedIn);

    const params = await sdk.buildExactInputSingleParams({
      ...baseQuote,
      amountIn: requestedIn,
      slippagePercent: 0.5,
      deadline,
    });
    assert.equal(params.amountIn, requestedIn);
    assert.equal(params.amountOutMinimum, (quote.amountOut * 9950n) / 10000n);
  });

  it("enforces exact quoted amountOut in buildExactOutputParams and rejects over-fills", async () => {
    const multihopBase = {
      tokenIn: TOKEN_A,
      tokenOut: TOKEN_C,
      pools: [POOL_AB, POOL_BC],
      recipient: RECIPIENT,
      amountOut: 1000n,
      slippagePercent: 0.5,
      deadline: 12345n,
      quoterAddress: QUOTER,
    };

    for (const badOut of [0n, 500n, 1001n]) {
      await assert.rejects(
        sdk.buildExactOutputParams({
          ...multihopBase,
          publicClient: mockQuoteClient([200n, badOut]),
        }),
        exactOutputMismatchPattern(badOut, 1000n),
      );
    }

    const multihopOk = await sdk.buildExactOutputParams({
      ...multihopBase,
      publicClient: mockQuoteClient([200n, 1000n]),
    });
    assert.equal(multihopOk.amountOut, 1000n);
    assert.equal(multihopOk.amountInMaximum, 201n);

    await assert.rejects(
      sdk.buildExactOutputSingleParams({
        publicClient: mockQuoteClient([200n, 1001n]),
        pool: POOL_AB,
        tokenIn: TOKEN_A,
        tokenOut: TOKEN_B,
        recipient: RECIPIENT,
        amountOut: 1000n,
        slippagePercent: 0.5,
        deadline: 12345n,
        quoterAddress: QUOTER,
      }),
      exactOutputMismatchPattern(1001n, 1000n),
    );
  });
});
