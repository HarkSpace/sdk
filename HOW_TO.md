# How to use `@metric.xyz/metric-omm-sdk-v1`

Recipes for swapping, quoting, providing liquidity and creating pools on the deployed v1
contracts. Every code block is copied from `examples/` and typechecked; the recipes also run in
the test suite.

- [Swaps](#swaps): [multihop](#multihop), [pay or receive ETH](#pay-or-receive-eth), [from the route API](#from-the-route-api)
- [Quotes](#quotes)
- [Add liquidity](#add-liquidity): [weighted](#weighted-add-default), [exact shares](#exact-shares-for-scripts), [paying with ETH](#paying-with-eth)
- [Remove liquidity](#remove-liquidity)
- [Create a pool](#create-a-pool), [register it with its oracle](#register-a-pool-with-its-oracle)
- [Read a pool](#read-a-pool), [stop-loss status](#stop-loss-status)
- [Swap with an external fallback](#swap-with-an-external-fallback)
- [Reference](#reference): [plans vs calldata](#liquidity-plans-vs-calldata), [WETH checks](#weth-checks), [external swap internals](#external-swap-internals), [common mistakes](#common-mistakes)

**Before you start.** `publicClient`, `walletClient` and `addresses` come from the
[README quick start](./README.md#quick-start). Addresses are viem `Address` values; amounts are
`bigint` base units (`parseUnits("1.5", decimals)`). Unless a recipe's **Needs:** line says
otherwise, `pool`, `tokenIn`, `tokenOut` and `amountIn` mean what they do in the quick start. ETH means the chain's native coin and WETH
its wrapped token, `addresses.wrappedNative` (WAVAX, WBNB, … on other chains).

## Swaps

Send swaps to `addresses.simpleRouter` and approve an ERC-20 `tokenIn` on it first
([single-pool example](./README.md#quick-start)). Send plain (non-native) swaps with `value: 0`:
the router does not refund ETH attached to them. To pay in ETH, use the native-payment helpers
below. Builders quote the pool live and turn
`slippagePercent` into `amountOutMinimum`; `quoterAddress` defaults to the bundled quoter for
`publicClient`'s chain. For exact output, use `buildExactOutput*Params` with
`encodeExactOutput*Calldata`, which set `amountInMaximum` instead.

### Multihop

Needs: `poolA` (`tokenIn` → middle token) and `poolB` (middle token → `tokenOut`).

<!-- snippet: examples/swapMultihop.ts -->
```typescript
import { buildExactInputParams, encodeExactInputCalldata } from "@metric.xyz/metric-omm-sdk-v1";

const params = await buildExactInputParams({
  publicClient,
  tokenIn,
  tokenOut,
  pools: [poolA, poolB],
  recipient: walletClient.account.address,
  amountIn,
  slippagePercent: 0.5,
  deadline: BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
  quoterAddress: addresses.quoter,
});

const hash = await walletClient.sendTransaction({
  to: addresses.simpleRouter,
  data: encodeExactInputCalldata(params),
});
```
<!-- /snippet -->

### Pay or receive ETH

Native helpers take `chainId, wrappedNative` as their last two arguments, only to check that the
token really is WETH. The recipes pass `null, addresses.wrappedNative`
([other options](#weth-checks)).

Pay in ETH: build the swap with WETH as `tokenIn` and send ETH as `value`. Needs: `token`, the
token you receive.

<!-- snippet: examples/swapNativeEth.ts#eth-in -->
```typescript
import {
  buildExactInputSingleParams,
  prepareExactInputSingleSupportingNativePaymentCalldata,
} from "@metric.xyz/metric-omm-sdk-v1";

const params = await buildExactInputSingleParams({
  publicClient,
  pool,
  tokenIn: addresses.wrappedNative,
  tokenOut: token,
  recipient: walletClient.account.address,
  amountIn,
  slippagePercent: 0.5,
  deadline: BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
  quoterAddress: addresses.quoter,
});

const hash = await walletClient.sendTransaction({
  to: addresses.simpleRouter,
  data: prepareExactInputSingleSupportingNativePaymentCalldata(
    params,
    null,
    addresses.wrappedNative,
  ),
  value: params.amountIn,
});
```
<!-- /snippet -->

Receive ETH: build with WETH as `tokenOut`. The helper sends the output to the router, which
unwraps it to `params.recipient`. Approve `token` on the router first.

<!-- snippet: examples/swapNativeEth.ts#eth-out -->
```typescript
import { prepareExactInputSingleAndUnwrapCalldata } from "@metric.xyz/metric-omm-sdk-v1";

const params = await buildExactInputSingleParams({
  publicClient,
  pool,
  tokenIn: token,
  tokenOut: addresses.wrappedNative,
  recipient: walletClient.account.address,
  amountIn,
  slippagePercent: 0.5,
  deadline: BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
  quoterAddress: addresses.quoter,
});

const hash = await walletClient.sendTransaction({
  to: addresses.simpleRouter,
  data: prepareExactInputSingleAndUnwrapCalldata(
    params,
    addresses.simpleRouter,
    null,
    addresses.wrappedNative,
  ),
});
```
<!-- /snippet -->

| You want | Helper (`Single` for one pool) | `value` |
| --- | --- | --- |
| Pay in ETH, exact input | `prepareExactInput[Single]SupportingNativePaymentCalldata` | up to `amountIn`; a shortfall is pulled as WETH, so approve WETH on the router |
| Pay in ETH, exact output | `prepareExactOutput[Single]SupportingNativePaymentCalldata` | any; a shortfall against the actual input is pulled as WETH, unused ETH is refunded |
| Receive ETH | `prepareExactInput[Single]AndUnwrapCalldata`, `prepareExactOutput[Single]AndUnwrapCalldata` | none |

### ERC-4626 underlying assets (wrap / unwrap)

When a pool trades ERC-4626 **vault shares** (`tokenIn` / `tokenOut`) but the caller holds or wants
the vault's **underlying asset** (`vault.asset()`), use the composable settlement builders:
`prepareExactInputSingleSwapCalldata`, `prepareExactInputSwapCalldata`,
`prepareExactOutputSingleSwapCalldata`, or `prepareExactOutputSwapCalldata`. Each side (`input` /
`output`) independently takes `{ kind: "direct" }` (default — plain ERC-20 or already-held vault
shares), `{ kind: "native" }`, `{ kind: "erc4626Asset", ... }`, or
`{ kind: "nativeErc4626Asset", ... }`, plus an optional `fallback` for external-swap sequences.
Approve the underlying `assetIn` on `addresses.simpleRouter`.

<!-- snippet: examples/swapErc4626.ts -->
```typescript
import { prepareExactInputSingleSwapCalldata } from "@metric.xyz/metric-omm-sdk-v1";

const data = prepareExactInputSingleSwapCalldata({
  params, // pool-level params: tokenIn = vaultIn shares, tokenOut = vaultOut shares
  simpleRouter: addresses.simpleRouter,
  input: { kind: "erc4626Asset", asset: assetIn, amount: assetAmountIn },
  output: { kind: "erc4626Asset", asset: assetOut, amountOutMinimum: assetAmountOutMinimum },
});

const hash = await walletClient.sendTransaction({
  to: addresses.simpleRouter,
  data,
});
```
<!-- /snippet -->

With `erc4626Asset` or `nativeErc4626Asset` input, unused vault shares are automatically unwrapped
to `refundRecipient` as the underlying asset or ETH. This covers exact-output swaps and single-hop
exact-input swaps that stop early at `priceLimitX64` or when the pool runs out of liquidity.
`refundRecipient` defaults to `params.recipient`, because the calldata does not know who will send
it. **When the payer and `params.recipient` differ, set `refundRecipient` to the payer**, or the
unspent input goes to the recipient. With `nativeErc4626Asset` input and a `fallback` whose
`tokenIn` is set explicitly to WETH, pass `chainId` or `wrappedNative` (or `input.asset`) so the
builder can recognise WETH; otherwise unspent fallback input comes back as WETH instead of ETH. To
spend both underlying assets and already-held
vault shares in one swap, pass optional `sharesPullAmount` on the `erc4626Asset` or
`nativeErc4626Asset` input.

### From the route API

Execute a route from `POST /public/v1/evm/:chain_id/route` without quoting again. Request
`maxRoutes: 1`, because the SDK rejects split routes. Needs: `routeApiBase`, the API's base URL,
and `chainId`.

<!-- snippet: examples/swapFromRoute.ts -->
```typescript
import {
  encodeExactInputCalldata,
  encodeExactInputSingleCalldata,
  prepareExactInputFromRoute,
  type RouteResponse,
} from "@metric.xyz/metric-omm-sdk-v1";

const response = await fetch(`${routeApiBase}/public/v1/evm/${chainId}/route`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ tokenIn, tokenOut, amountIn: amountIn.toString(), maxRoutes: 1 }),
});
if (!response.ok) throw new Error(`route API returned ${response.status}`);
const route = (await response.json()) as RouteResponse;

const prepared = await prepareExactInputFromRoute({
  publicClient,
  route,
  recipient: walletClient.account.address,
  deadline: BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
  slippagePercent: 0.5,
});

const hash = await walletClient.sendTransaction({
  to: addresses.simpleRouter,
  data:
    prepared.kind === "single"
      ? encodeExactInputSingleCalldata(prepared.params)
      : encodeExactInputCalldata(prepared.params),
});
```
<!-- /snippet -->

For an `exact_out` route use `prepareExactOutputFromRoute` with `encodeExactOutputSingleCalldata`
/ `encodeExactOutputCalldata`. To pay in ETH, request the route with WETH as `tokenIn`, encode with
`prepareExactInputSingleSupportingNativePaymentCalldata(prepared.params, null, addresses.wrappedNative)`
(or `prepareExactInputSupportingNativePaymentCalldata` when `prepared.kind` is `"multihop"`), and
send `prepared.params.amountIn` as `value`.

## Quotes

Get the expected output without sending a transaction (an `eth_call` to the SwapQuoter). This
reverts on
[pools priced at trade time](./README.md#pools-priced-at-trade-time).
Needs: `recipient`, the address that would receive the output, and `poolA` / `poolB` for the path quote.

<!-- snippet: examples/quoteLive.ts -->
```typescript
import { quoteLiveExactIn, quoteLiveExactInSingle } from "@metric.xyz/metric-omm-sdk-v1";

const singlePoolQuote = await quoteLiveExactInSingle({
  publicClient,
  pool,
  tokenIn,
  tokenOut,
  recipient,
  amountIn,
  quoterAddress: addresses.quoter,
});

const pathQuote = await quoteLiveExactIn({
  publicClient,
  tokenIn,
  tokenOut,
  pools: [poolA, poolB],
  recipient,
  amountIn,
  quoterAddress: addresses.quoter,
});
```
<!-- /snippet -->

`quoteHypotheticalExactInput[Single]` and `quoteHypotheticalExactOutput[Single]` quote against
prices you supply instead of the live oracle: per-pool bid, ask and reference prices in X64
format (price × 2^64, as a `bigint`).

## Add liquidity

Send adds to `addresses.liquidityAdder` and approve both pool tokens on it. A position is keyed by
its owner and a `salt`, a position ID (default `0n`). Builders return the `salt` they used; store
it, because adding to or removing from that position needs it. `*SelfCalldata` encoders credit
the sender; `*WithOwnerCalldata` encoders credit a different `owner`.

### Weighted add (default)

Pass relative weights per bin and the most you will spend of each token (`maxAmountToken0` /
`maxAmountToken1`, usually wallet balances). The LiquidityAdder sizes the deposit on-chain to the
largest that fits both caps. `maxOracleDistanceChangePercent` is your tolerance for swaps landing
first: if they move the pool's distance from the oracle price by more than that percent between
building and execution, the add reverts with `BinPositionOutOfBounds`.

`currentPriceX64` is the pool's reference price (X64) from its price provider; that call reverts
on [pools priced at trade time](./README.md#pools-priced-at-trade-time). The recipe drops bins
outside `lowestBin` … `highestBin`, because the builder throws on them.

<!-- snippet: examples/addLiquidityWeighted.ts -->
```typescript
import { erc20Abi } from "viem";
import * as v1 from "@metric.xyz/metric-omm-sdk-v1";
import { PriceProviderAbi } from "@metric.xyz/metric-omm-sdk-v1/abis";

const [immutables, slot0, priceProvider] = await Promise.all([
  v1.getPoolImmutables(publicClient, addresses.factory, pool),
  v1.getSlot0(publicClient, addresses.dataProvider, pool),
  v1.getPriceProvider(publicClient, addresses.dataProvider, pool),
]);
const { result: quote } = await publicClient.simulateContract({
  address: priceProvider,
  abi: PriceProviderAbi,
  functionName: "getQuote",
  // The provider prices for msg.sender, so the call must come from the pool.
  account: pool,
});
const [, , currentPriceX64] = quote;

const shape = [
  { offset: -2, weight: 1 },
  { offset: -1, weight: 2 },
  { offset: 0, weight: 3 },
  { offset: 1, weight: 2 },
  { offset: 2, weight: 1 },
];
const binsInRange = shape
  .map(({ offset, weight }) => ({ bin: slot0.curBinIdx + offset, weight }))
  .filter(({ bin }) => bin >= immutables.lowestBin && bin <= immutables.highestBin);

const params = await v1.buildAddLiquidityWeightedParams({
  publicClient,
  factoryAddress: addresses.factory,
  dataProviderAddress: addresses.dataProvider,
  poolAddress: pool,
  bins: binsInRange.map(({ bin }) => bin),
  weights: binsInRange.map(({ weight }) => weight),
  currentPriceX64,
  maxAmountToken0,
  maxAmountToken1,
  maxOracleDistanceChangePercent: 0.5,
});

for (const [token, amount] of [
  [immutables.token0, maxAmountToken0],
  [immutables.token1, maxAmountToken1],
] as const) {
  const approveHash = await walletClient.writeContract({
    address: token,
    abi: erc20Abi,
    functionName: "approve",
    args: [addresses.liquidityAdder, amount],
  });
  await publicClient.waitForTransactionReceipt({ hash: approveHash });
}

const hash = await walletClient.sendTransaction({
  to: addresses.liquidityAdder,
  data: v1.encodeAddLiquidityWeightedSelfCalldata({ pool, ...params }),
});
```
<!-- /snippet -->

### Exact shares (for scripts)

Frontends should use the weighted add. Shares are fixed at build time, so if swaps move the pool
first the add can need more than your caps and revert. `specAmountBufferPercent` adds headroom to
the caps, and `prepareLiquidityCursorBounds` sets the same tolerance as the weighted add. Needs:
`amountPerBin` (token0 base units, because `amountIsInToken0: true`) and `currentPrice` (token1
per token0, in whole tokens).

<!-- snippet: examples/addLiquidityExactShares.ts -->
```typescript
import { erc20Abi } from "viem";
import * as v1 from "@metric.xyz/metric-omm-sdk-v1";

const binsEachSide = 5;
const [immutables, slot0] = await Promise.all([
  v1.getPoolImmutables(publicClient, addresses.factory, pool),
  v1.getSlot0(publicClient, addresses.dataProvider, pool),
]);

const [salt, plan, maxAmountToken0, maxAmountToken1] =
  await v1.buildModifyLiquidityArgsForUniformAddition({
    publicClient,
    factoryAddress: addresses.factory,
    dataProviderAddress: addresses.dataProvider,
    poolAddress: pool,
    amountInTokensPerBin: amountPerBin,
    amountIsInToken0: true,
    currentPrice,
    lowerBin: Math.max(immutables.lowestBin, slot0.curBinIdx - binsEachSide),
    upperBin: Math.min(immutables.highestBin, slot0.curBinIdx + binsEachSide),
  });
const cursorBounds = await v1.prepareLiquidityCursorBounds({
  publicClient,
  pool,
  maxOracleDistanceChangePercent: 0.5,
  factoryAddress: addresses.factory,
  dataProviderAddress: addresses.dataProvider,
});

for (const [token, amount] of [
  [immutables.token0, maxAmountToken0],
  [immutables.token1, maxAmountToken1],
] as const) {
  const approveHash = await walletClient.writeContract({
    address: token,
    abi: erc20Abi,
    functionName: "approve",
    args: [addresses.liquidityAdder, amount],
  });
  await publicClient.waitForTransactionReceipt({ hash: approveHash });
}

const hash = await walletClient.sendTransaction({
  to: addresses.liquidityAdder,
  data: v1.encodeAddLiquidityExactSharesSelfCalldata({
    pool,
    salt,
    deltas: v1.additionPlanToPoolLiquidityDelta(plan),
    maxAmountToken0,
    maxAmountToken1,
    ...cursorBounds,
  }),
});
```
<!-- /snippet -->

For a different amount per bin, use `buildAddLiquidityExactSharesParamsFromBinTargets`, which
returns the pool delta ready for the encoder.

### Paying with ETH

On a WETH pool, pay the WETH side in ETH: send the WETH cap as `value`. A shortfall is pulled as
WETH and unused ETH is refunded. Approve the other token on the LiquidityAdder. Needs:
`amountPerBin` (WETH base units) and `currentPrice`.

<!-- snippet: examples/addLiquidityNativeEth.ts -->
```typescript
import { isAddressEqual } from "viem";
import * as v1 from "@metric.xyz/metric-omm-sdk-v1";

const binsEachSide = 2;
const [immutables, slot0] = await Promise.all([
  v1.getPoolImmutables(publicClient, addresses.factory, pool),
  v1.getSlot0(publicClient, addresses.dataProvider, pool),
]);
const wethIsToken0 = isAddressEqual(immutables.token0, addresses.wrappedNative);

const [salt, plan, maxAmountToken0, maxAmountToken1] =
  await v1.buildModifyLiquidityArgsForUniformAddition({
    publicClient,
    factoryAddress: addresses.factory,
    dataProviderAddress: addresses.dataProvider,
    poolAddress: pool,
    amountInTokensPerBin: amountPerBin,
    amountIsInToken0: wethIsToken0,
    currentPrice,
    lowerBin: Math.max(immutables.lowestBin, slot0.curBinIdx - binsEachSide),
    upperBin: Math.min(immutables.highestBin, slot0.curBinIdx + binsEachSide),
  });

const hash = await walletClient.sendTransaction({
  to: addresses.liquidityAdder,
  data: v1.prepareAddLiquidityExactSharesSelfSupportingNativePaymentCalldata({
    pool,
    salt,
    deltas: v1.additionPlanToPoolLiquidityDelta(plan),
    maxAmountToken0,
    maxAmountToken1,
  }),
  value: wethIsToken0 ? maxAmountToken0 : maxAmountToken1,
});
```
<!-- /snippet -->

For weighted adds use `prepareAddLiquidityWeightedSelfSupportingNativePaymentCalldata` (or the
`WithOwner` variant).

### ERC-4626 underlying assets

When one or both pool legs are ERC-4626 **vault shares** and the caller holds the underlying
**asset** (`vault.asset()`), use `prepareAddLiquidityExactSharesCalldata` or
`prepareAddLiquidityWeightedCalldata` (omit `params.owner` for caller-owned positions, or set it for
explicit ownership). Set `token0` / `token1` independently to `"direct"`, `"native"`,
`"erc4626Asset"`, or `"nativeErc4626Asset"`. Pass `PAYER_BALANCE` for vault (`erc4626Asset` /
`nativeErc4626Asset`) and `native` leg caps **when using ERC-4626 (`ThisPayer`) mode** — never on a
`direct` leg or when neither leg is a vault (those paths take explicit amounts). Provide
`refundRecipient` (defaults to `params.owner` — third-party payers / relayers should set
`refundRecipient` explicitly so leftovers return to the payer).

<!-- snippet: examples/addLiquidityErc4626.ts -->
```typescript
import { PAYER_BALANCE, prepareAddLiquidityWeightedCalldata } from "@metric.xyz/metric-omm-sdk-v1";

const data = prepareAddLiquidityWeightedCalldata({
  params: {
    pool,
    salt,
    weightDeltas,
    maxAmountToken0: PAYER_BALANCE,
    maxAmountToken1: PAYER_BALANCE,
    ...bounds,
  },
  liquidityAdder: addresses.liquidityAdder,
  wrappedNative: addresses.wrappedNative,
  refundRecipient: walletClient.account.address,
  token0: { kind: "native" },
  token1: { kind: "erc4626Asset", vault: vault1, asset: asset1, amount: asset1Amount },
});

const hash = await walletClient.sendTransaction({
  to: addresses.liquidityAdder,
  data,
  value: ethAmount,
});
```
<!-- /snippet -->

### Zap liquidity (single-sided or arbitrary ratio)

`MetricOmmPoolLiquidityZap` deposits token0 and token1 in any ratio (including single-sided) into a
weighted bin shape by swapping the excess token in the same pool and refunding any leftover.
`buildZapInParams` computes cursor bounds and defaults `valueWeights: true` so `weights` express
target value proportions at the pre-swap mid price. Simulate with `simulateZapIn` to set
`minAmount0Deposited` / `minAmount1Deposited` from the expected deposit minus slippage.

<!-- snippet: examples/zapLiquidity.ts -->
```typescript
import { erc20Abi } from "viem";
import {
  buildZapInParams,
  encodeZapInCalldata,
  estimateZapSwap,
  simulateZapIn,
  type ChainAddresses,
} from "@metric.xyz/metric-omm-sdk-v1";

const params = await buildZapInParams({
  publicClient,
  pool,
  owner: walletClient.account.address,
  bins,
  weights,
  amount0In,
  amount1In: 0n,
  maxOracleDistanceChangePercent: 1,
  maxDeviationE6: 5_000, // 0.5%
  deadline,
  salt,
  factoryAddress: addresses.factory,
  dataProviderAddress: addresses.dataProvider,
});

// Optional: inspect the first swap the zap will make before approving.
const estimate = await estimateZapSwap({
  publicClient,
  params,
  liquidityZapAddress: liquidityZap,
});

const approveHash = await walletClient.writeContract({
  address: token0,
  abi: erc20Abi,
  functionName: "approve",
  args: [liquidityZap, amount0In],
});
await publicClient.waitForTransactionReceipt({ hash: approveHash });

// Simulate to derive minAmount0Deposited / minAmount1Deposited (e.g. 1% slippage).
const preview = await simulateZapIn({
  publicClient,
  params,
  account: walletClient.account,
  liquidityZapAddress: liquidityZap,
});

const hash = await walletClient.sendTransaction({
  to: liquidityZap,
  data: encodeZapInCalldata({
    ...params,
    minAmount0Deposited: (preview.amount0Deposited * 99n) / 100n,
    minAmount1Deposited: (preview.amount1Deposited * 99n) / 100n,
  }),
});
```
<!-- /snippet -->

For native ETH on a WETH leg, use `prepareZapInSupportingNativePaymentCalldata(params)` and attach
`value`. For ERC-4626 vault legs funded with underlying assets (or native ETH), use
`prepareZapInCalldata` — it wraps via `multicall` + `zapInThisPayer` with `refundTo = liquidityZap`
and unwraps/sweeps both legs in cleanup:

<!-- snippet: examples/zapLiquidity.ts#erc4626 -->
```typescript
import {
  PAYER_BALANCE,
  prepareZapInCalldata,
  type ZapInParams,
} from "@metric.xyz/metric-omm-sdk-v1";

const data = prepareZapInCalldata({
  params: { ...params, amount0In: PAYER_BALANCE, amount1In: 0n },
  liquidityZap,
  refundRecipient: walletClient.account.address,
  token0: { kind: "erc4626Asset", vault: vault0, asset: asset0, amount: asset0Amount },
  // `token` is required even when amount1In === 0n so any token1 refund from the swap is swept.
  token1: { kind: "direct", token: token1 },
});

const hash = await walletClient.sendTransaction({
  to: liquidityZap,
  data,
});
```
<!-- /snippet -->

#### Soft-failing zaps (`allowFailure`)

`prepareZapInCalldata({ ..., allowFailure: true })` runs the zap inside the zap contract's
`sequence`, so a zap that cannot deposit (a moved price, a deviation bound) does not revert the
transaction; the caller's tokens stay with the caller. A `refundETH` step runs after the zap whether
it succeeded or failed, so unspent ETH always comes back to `msg.sender`.

> **Set the gas limit yourself (and pass `minGas` for wallets that re-estimate).** Estimation
> searches for the lowest gas at which the transaction succeeds, and a soft-failing zap "succeeds"
> even when it runs out of gas and deposits nothing. Estimate the same zap built with
> `allowFailure: false` (which reverts instead of soft-failing) using the same `value` you will
> send, add a buffer, and pass that limit as `gas`. On upgraded zap contracts, also pass `minGas` to
> `prepareZapInCalldata({ ..., allowFailure: true, minGas })` so the prepended
> `Sequence.requireGas(minGas)` step forces wallet `eth_estimateGas` calls to floor at `minGas`
> without consuming unused gas on-chain.

```typescript
// `value` is the ETH for a native leg, or 0n; use the same value for both calls.
const strictGas = await publicClient.estimateGas({
  account: walletClient.account.address,
  to: liquidityZap,
  data: prepareZapInCalldata({ ...options, allowFailure: false }),
  value,
});
const minGas = (strictGas * 5n) / 4n;
const hash = await walletClient.sendTransaction({
  to: liquidityZap,
  data: prepareZapInCalldata({ ...options, allowFailure: true, minGas }),
  value,
  // Leave headroom above `minGas` for intrinsic tx and calldata gas before `requireGas` runs
  // (wallets that overwrite `gas` via `eth_estimateGas` include that overhead automatically).
  gas: minGas + 100_000n,
});
```

Check the `ZapIn` event in the receipt to tell a deposit from a soft failure, and pass
`receipt.logs` to `parseSequenceStepFailedLogs` to decode the soft-failure reason.

## Remove liquidity

Send to the pool itself, from the position owner; the pool reverts for anyone else. No approval is
needed. Needs: `positionSalt`, the `salt` the position was added with. To remove per-bin amounts
instead of a percentage, build the plan with `buildModifyLiquidityArgsForRemoval` and its `specs`.
Removals pay out WETH, not ETH.

<!-- snippet: examples/removeLiquidity.ts -->
```typescript
import * as v1 from "@metric.xyz/metric-omm-sdk-v1";

const owner = walletClient.account.address;
const [salt, plan] = await v1.buildModifyLiquidityArgsForPercentageRemoval({
  publicClient,
  dataProviderAddress: addresses.dataProvider,
  poolAddress: pool,
  owner,
  salt: positionSalt,
  percentageToRemove: 100,
});

const hash = await walletClient.sendTransaction({
  to: pool,
  data: v1.encodeRemoveLiquidityCalldata({
    owner,
    salt,
    deltas: v1.removalPlanToPoolLiquidityDelta(plan),
  }),
});
```
<!-- /snippet -->

## Create a pool

Needs: the `priceProvider` that prices the pair; `token0` and `token1` in the order it reports
(`token0()` / `token1()`, otherwise creation reverts); `token0Decimals` / `token1Decimals`; and
`token0PriceUsd` / `token1PriceUsd` as numbers. To
simulate first and get `{ hash, poolAddress }`, call
`createPool(publicClient, walletClient, addresses.factory, params, account)` instead of sending.

<!-- snippet: examples/createPool.ts -->
```typescript
import * as v1 from "@metric.xyz/metric-omm-sdk-v1";

const admin = walletClient.account.address;
const tenOnePercentBins = v1.createUniformBins(10, 10_000);

// Initial scaled token amounts per 1e18 shares, from the opening price (token1 per token0).
// Recommended for pools using OracleValueStopLossExtension.
const { initialScaledAmount0PerE18Shares, initialScaledAmount1PerE18Shares } =
  v1.recommendedInitialScaledAmounts(token0PriceUsd / token1PriceUsd);

const params: v1.CreatePoolFactoryParams = {
  token0,
  token1,
  priceProvider,
  admin,
  adminFeeDestination: admin,
  adminSpreadFeeE6: 5_000, // 0.5%
  adminNotionalFeeE8: 0,
  // Values below the factory's current default are clamped up on-chain; 0 defers to it entirely.
  protocolSpreadFeeE6: 0,
  protocolNotionalFeeE8: 0,
  curBinDistFromProvidedPricePercent: 0,
  initialScaledAmount0PerE18Shares,
  initialScaledAmount1PerE18Shares,
  // Smallest share delta worth >= $10 per bin, so a near-empty bin can't cheaply move the
  // stop-loss watermarks. Pools without the extension can use computeMinimumOperationalLiquidity.
  minimalOperationalLiquidity: v1.recommendedMinimalOperationalLiquidity({
    initialScaledAmount0PerE18Shares,
    initialScaledAmount1PerE18Shares,
    token0PriceUsd,
    token1PriceUsd,
    token0Decimals,
    token1Decimals,
  }),
  bidAskRefAsymmetryX8: v1.DISABLED_BID_ASK_REF_ASYMMETRY_X8,
  nonNegativeBins: tenOnePercentBins,
  negativeBins: tenOnePercentBins,
};

const hash = await walletClient.sendTransaction({
  to: addresses.factory,
  data: v1.encodeCreatePoolCalldata(params),
});
```
<!-- /snippet -->

Set `salt` (`bytes32`, unrelated to position salts) for a deterministic pool address; otherwise
each encode picks a random one. Each side holds at most 32,768 bins. A bin's width is its
`lengthE6`, in millionths of price (`10_000` = 1%); starting from
`curBinDistFromProvidedPricePercent`, the summed widths must stay within the factory's
bin-distance limits (by default −500,000 … 1,000,000 E6). Read the new pool's address from the
`PoolCreated` event in the receipt.

Extensions (up to seven) are fixed at creation:

| Field | Build with |
| --- | --- |
| `extensions` | addresses from `addresses.extensions` |
| `extensionOrders` | `buildExtensionOrders`, e.g. `{ afterSwap: [1] }` runs the first extension after each swap |
| `extensionInitData` | `encodeOracleStopLossInitData`, or `EMPTY_EXTENSION_INIT_DATA` for extensions without init data |

After creation the pool admin sets allowlists and limits with the extension encoders
(`encodeSetAllowedToDepositCalldata`, `encodeSetAllowedToSwapCalldata`, …).

### Register a pool with its oracle

If the pool's price provider uses an off-chain oracle, register the pool with that oracle once, for
a fee, so the oracle serves the pool its feed. `registerPool` reads and pays the fee;
`getPoolOracleStatus` returns registration, blacklist status and the fee in one call. Needs:
`oracleAddress` and `feedId`, the price provider's `offchainOracle()` and `offchainFeedId()`.

<!-- snippet: examples/registerPool.ts -->
```typescript
import { isPoolRegistered, registerPool } from "@metric.xyz/metric-omm-sdk-v1";

if (!(await isPoolRegistered(publicClient, oracleAddress, feedId, pool))) {
  await registerPool({
    publicClient,
    walletClient,
    oracleAddress,
    feedId,
    pool,
    factory: addresses.factory,
    account: walletClient.account.address,
  });
}
```
<!-- /snippet -->

## Read a pool

`immutables` holds the tokens, scales and bin range; `state` holds the current bin and the position
inside it (`curBinIdx`, `curPosInBin`), the distance from the oracle price, fees and token totals. For per-bin data use `getBinStatesScaled`, for positions
`getPositionBinSharesFromDataProvider`, and for fee configuration `getPoolFeeConfig`.

<!-- snippet: examples/readPool.ts -->
```typescript
import { getPoolImmutables, getPoolState } from "@metric.xyz/metric-omm-sdk-v1";

const [immutables, state] = await Promise.all([
  getPoolImmutables(publicClient, addresses.factory, pool),
  getPoolState(publicClient, addresses.dataProvider, pool),
]);
```
<!-- /snippet -->

### Stop-loss status

For pools with the OracleValueStopLossExtension: check whether a stop-loss currently blocks swaps
in either direction, and how long until it lifts. The bid and ask must come from the pool's price
provider at the same block; that read reverts on
[pools priced at trade time](./README.md#pools-priced-at-trade-time).

<!-- snippet: examples/stopLossStatus.ts -->
```typescript
import { getOracleStopLossAnyBinStatus, getPriceProvider } from "@metric.xyz/metric-omm-sdk-v1";
import { PriceProviderAbi } from "@metric.xyz/metric-omm-sdk-v1/abis";

const priceProvider = await getPriceProvider(publicClient, addresses.dataProvider, pool);
const {
  result: [bidPriceX64, askPriceX64],
} = await publicClient.simulateContract({
  address: priceProvider,
  abi: PriceProviderAbi,
  functionName: "getQuote",
  // The provider prices for msg.sender, so the call must come from the pool.
  account: pool,
});

const status = await getOracleStopLossAnyBinStatus({
  publicClient,
  extension: addresses.extensions.oracleValueStopLossExtension,
  dataProvider: addresses.dataProvider,
  pool,
  bidPriceX64,
  askPriceX64,
});
```
<!-- /snippet -->

- `status.isAnyBinStopLossBreached`: at least one bin blocks a direction. A swap is only blocked
  if its path crosses such a bin; check `status.breachedBins[i].blocksZeroForOne` /
  `blocksOneForZero` for the bins your trade touches.
- `status.secondsUntilZeroForOneResumes` / `secondsUntilOneForZeroResumes`: how long until the
  threshold decays enough for that direction to resume, or `null` if it never does.
- Offline: `evaluateOracleStopLoss` takes balances and watermarks you already have.

## Swap with an external fallback

One transaction that swaps through a Metric pool and, if that fails, through an aggregator quote
instead. Needs: `params` from `buildExactInputSingleParams` (other builders use the matching
fallback form below), plus `externalRouter` and
`externalRouterCalldata`: an aggregator quote for the same token pair, requested with
`addresses.externalSwapExecutor` as the payer (taker). Approve the input token on the
SimpleRouter, which funds the executor.

<!-- snippet: examples/swapWithExternalFallback.ts -->
```typescript
import { prepareExactInputSingleWithExternalSwapFallbackCalldata } from "@metric.xyz/metric-omm-sdk-v1";

const data = prepareExactInputSingleWithExternalSwapFallbackCalldata(params, {
  executor: addresses.externalSwapExecutor,
  externalRouter,
  externalRouterCalldata,
});
const hash = await walletClient.sendTransaction({ to: addresses.simpleRouter, data });
```
<!-- /snippet -->

- Both branches use the primary token pair, recipient, deadline and limits (`amountIn` /
  `amountOutMinimum`, or `amountInMaximum` / `amountOut`). For multihop, only the first and last
  tokens must match; the SDK cannot check tokens inside external calldata.
- The quote's output must go to the executor or to the final recipient: the router for
  `AndUnwrap`, otherwise `params.recipient`, which must not be the executor.

Every swap helper has a fallback form named
`prepareExact{Input|Output}[Single][SupportingNativePayment|AndUnwrap]WithExternalSwapFallbackCalldata`:

| Form | Arguments |
| --- | --- |
| plain | `(params, fallback, options?)` |
| `SupportingNativePayment` | `(params, fallback, chainId, wrappedNative, options?)` |
| `AndUnwrap` | `(params, fallback, simpleRouter, chainId, wrappedNative, options?)` |

A standalone external swap, without a Metric pool, that unwraps its WETH output to ETH. Needs:
`chainId` and `params` (`ExternalSwapParams`: `tokenIn`, `tokenOut` = WETH, `amountInMaximum`,
`amountOutMinimum`, `externalRouter`, `externalRouterCalldata`, `recipient`, `deadline`).

<!-- snippet: examples/swapWithExternalFallback.ts#standalone-unwrap -->
```typescript
import { prepareExternalSwapAndUnwrapCalldata } from "@metric.xyz/metric-omm-sdk-v1";

const data = prepareExternalSwapAndUnwrapCalldata(
  addresses.externalSwapExecutor,
  params,
  addresses.simpleRouter,
  chainId,
  null,
);
```
<!-- /snippet -->

The other standalone forms are `encodeExternalSwapCalldata(executor, params)` and
`prepareExternalSwapSupportingNativePaymentCalldata(executor, params, chainId, wrappedNative)`.
See [external swap internals](#external-swap-internals) for sequence results and custom
multicalls.

## Reference

### Liquidity plans vs calldata

Builders return a plan of `LiquidityDelta` entries (`{ bin, deltaShares }`). Encoders take the
on-chain `PoolLiquidityDelta` (`{ binIdxs, shares }`), with positive shares for both adds and
removes. Convert with the matching helper:

| Action | Plan from | Convert with | Encode with | Send to |
| --- | --- | --- | --- | --- |
| Weighted add | `buildAddLiquidityWeightedParams` (already converted) | — | `encodeAddLiquidityWeightedSelfCalldata` | `addresses.liquidityAdder` |
| Exact-shares add | `buildModifyLiquidityArgsForUniformAddition` / `ForAddition` | `additionPlanToPoolLiquidityDelta` | `encodeAddLiquidityExactSharesSelfCalldata` | `addresses.liquidityAdder` |
| Remove | `buildModifyLiquidityArgsForPercentageRemoval` / `ForRemoval` | `removalPlanToPoolLiquidityDelta` | `encodeRemoveLiquidityCalldata` | `pool` |

### WETH checks

Helpers with `SupportingNativePayment` or `AndUnwrap` check that the input (native payment) or
output (unwrap) token is WETH. For multihop this means the first or last path token.
Their last two arguments choose the check:

| `chainId` | `wrappedNative` | Check |
| --- | --- | --- |
| set | `null` | against the SDK's address for that chain |
| `null` | set | against the address you pass |
| set | set | both, and the two must agree |
| `null` | `null` | none; you are responsible |

Unknown chain IDs throw, even with an explicit address. Comparisons ignore letter case.

### External swap internals

The fallback helpers encode a router `sequence` of two swap multicalls (three steps when `{ minGas }` with `minGas > 0n` prepends a `requireGas(minGas)` guard). If the primary swap succeeds,
execution stops. If it fails, its multicall is rolled back and the external swap runs. If both
fail (or `requireGas` fails), the transaction reverts with `SequenceFailed(results, statuses)`: pass
the revert payload to `decodeMetricError(data)` to decode every failed step in `sequenceSteps` plus
nested `PriceProviderFailed` / `WrappedError` payloads. For soft-failing steps,
`parseSequenceStepFailedLogs(receipt.logs)` decodes 4-arg (and legacy 3-arg) `SequenceStepFailed`
logs and flags empty reverts (`0x` or legacy `Errors.FailedCall()`) with `isEmptyRevert: true`. An
expired deadline fails both branches with `TransactionExpired` before any external call.

`statuses` (also returned on success) uses `StepStatus`: `NOT_EXECUTED = 0`, `SUCCESS = 1`,
`FAILURE = 2`. Without `minGas`, primary success is `[1, 0]`, fallback success `[2, 1]`, both
failing `[2, 2]`; when `{ minGas }` (`> 0n`) prepends `requireGas` at step `0`, those indices
shift right by `1` (`[1, 1, 0]`, `[1, 2, 1]`, `[1, 2, 2]`, or `[2, 0, 0]` on `InsufficientGas`).
Unexecuted steps have result `"0x"`, and each result is capped at 4,096 bytes.

For custom sequences, `encodeSequenceCalldata(calls, { minGas })`, `encodeRequireGasCalldata`, and
the `OnStepSuccess` / `OnStepFailure` enums are exported (passing `minGas > 0n` prepends a
hard-reverting `requireGas(minGas)` step so wallet `eth_estimateGas` floors at `minGas`). `encodeExternalSwapCalldata(executor, params, payerIsRouter = false, refundAsNative =
false)`, also exported as `prepareExternalSwapCalldata`, temporarily funds `amountInMaximum` from
the caller and returns the unused input, so the caller only spends what the swap consumed:

| Flow | `payerIsRouter, refundAsNative` | Follow with, in the same multicall |
| --- | --- | --- |
| Token in, token out | `false, false` | nothing |
| ETH in, ETH refund | `false, true` | `encodeRefundETHCalldata()` |
| ETH in, WETH refund | `false, false` | `encodeRefundETHCalldata()` |
| Token in, ETH out | `false, false`, recipient = SimpleRouter | `encodeUnwrapWETH9Calldata(amountOutMinimum, recipient)` |

Both ETH flows need WETH as the input token. `refundAsNative = true` with any other token reverts.
To spend the output of an earlier step, set that step's recipient to the SimpleRouter and use
`payerIsRouter = true`. Leftovers then stay in the router; sweep them with
`encodeSweepTokenCalldata` or `encodeUnwrapWETH9Calldata` in the same multicall. Router balances
are public, so keep funding and spending atomic. Sweep and unwrap move the router's whole balance
of that token, and `refundETH` sends its whole ETH balance to the caller.

### Common mistakes

| Symptom | Cause and fix |
| --- | --- |
| Builder throws for a bin | Use bins within `immutables.lowestBin` … `immutables.highestBin`. A pool with `N` bins per side has bins `-N` … `N - 1`. |
| `ERC20InsufficientAllowance` | Approve the contract you send to: `liquidityAdder` for adds, `simpleRouter` for swaps. Removes need no approval. |
| `removeLiquidity` reverts | It must be sent by the position owner, with the `salt` used when adding. |
| Quotes, swap builders or `getQuote` revert on a WETH/USDC pool | The pool is [priced at trade time](./README.md#pools-priced-at-trade-time); use the Metric API for prices. |
| A pool read reverts | Pass `addresses.dataProvider`, not the pool, as `dataProviderAddress`. |
| Exact-shares add with hand-picked `shares` reverts on a mixed-decimal (e.g. 18/6) pool | Each bin's internal balance must fit in `uint104`. Add moderate share counts to empty bins, or derive shares from token amounts with `buildModifyLiquidityArgsForUniformAddition` / `ForAddition`. |
