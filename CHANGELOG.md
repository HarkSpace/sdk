# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **`Sequence.requireGas` encoding (`minGas`)** — `encodeRequireGasCalldata(minGas)`, `EncodeSequenceOptions`, and optional `minGas?: bigint` on `encodeSequenceCalldata`, `prepareZapInCalldata` (requires `allowFailure: true`), `prepareExact{Input,Output}{Single,}SwapCalldata` (both primary-only and fallback swaps), and all `prepareExact*WithExternalSwapFallbackCalldata` builders. Passing `minGas > 0n` prepends a hard-reverting `requireGas(minGas)` step so wallet `eth_estimateGas` floors at `minGas` without charging unused gas on-chain (requires upgraded `MetricOmmPoolLiquidityZap` / `MetricOmmSimpleRouter` contracts).
- **Recursive error and `SequenceStepFailed` log decoding** — `decodeMetricError(data, options?)` (handles `0x`, legacy `Errors.FailedCall()`, standard `Error(string)` / `Panic(uint256)`, Metric protocol/extension/executor/OpenZeppelin errors, and `OracleErrorsAbi`, recursively unwrapping `PriceProviderFailed`, `WrappedError`, and `SequenceFailed`) and `parseSequenceStepFailedLogs(logs, options?)` (decodes 4-arg `SequenceStepFailed` logs with selector lookup fallback for 4,096-byte truncated payloads, plus legacy 3-arg `bytes4` logs by default via `includeLegacy: true`).
- **`OracleErrorsAbi`** — curated ABI for `oracle-contracts` custom errors and compiled OpenZeppelin errors, exported from both the package root and `/abis`.

### Changed

- **Synced periphery ABIs & ref** — pinned `metricPeripheryRef` to `5579f02aaac7e270ac00b503761c34d8bcda837b` and updated `MetricOmmPoolLiquidityZapAbi`, `MetricOmmSimpleRouterAbi`, and `MetricOmmPoolLiquidityAdderAbi` for `requireGas(uint256)`, `InsufficientGas(uint256,uint256)`, 4-arg `SequenceStepFailed(address indexed caller, uint256 index, bytes4 selector, bytes reason)`, and raw-bubbling `Multicall` (dropping `Errors.FailedCall()`).
- **Primary-only swaps with `minGas`** — when `minGas > 0n` wraps a single-call primary-only swap in `sequence`, the swap is wrapped in `multicall` with a trailing `refundETH` so stray `msg.value` is still returned.
- **Docs** — updated `HOW_TO.md` (soft-failing zap `minGas` guidance, trailing `options?` on fallback swap helpers, shifted `StepStatus` indices when `minGas > 0n`, and `decodeMetricError` / `parseSequenceStepFailedLogs`) and `README.md` (`OracleErrorsAbi`).

## [0.9.0] - 2026-12-12

### Breaking changes

- **Periphery redeployment** (from `metric-periphery` `04138568c04e9b86e34da5432d3d4f8ceef425de`, all 12 chains) — `simpleRouter` is now `0xfbE0C77E5Ac02bAd241fd430307478Eb91A8A92B`, `liquidityAdder` `0x768587F812460B85adD52Ec6974Ca942E1fEF945`, `externalSwapExecutor` `0xBD083a5F73E4762a3F08C101661fFD236dE31227`, `dataProvider` `0x9831026ce8D3C797D629A34D3200195194861116` and `quoter` `0x3A2fAa92eeC77A0Cc435760A710D7cE13F000D7c`. Applications must update their transaction and approval targets.
- **`ChainAddresses`** — new required fields `liquidityZap` and `extensions.binShareCapExtension`. Code that builds its own `ChainAddresses` objects must set them.

### Added

- **ERC-4626 payment encoders & `PAYER_BALANCE`** — `encodePullCalldata`, `encodeWrapETHCalldata`, `encodeWrapERC4626Calldata`, `encodeUnwrapERC4626Calldata`, `encodeExact{Input,Output}{Single,}ThisPayerCalldata`, and `encodeAddLiquidity{ExactShares,Weighted}{Self,WithOwner}ThisPayerCalldata`, plus `PAYER_BALANCE` (`type(uint128).max`).
- **Composable swap & liquidity-add settlement builders** — `prepareExact{Input,Output}{Single,}SwapCalldata` (with optional external-swap `fallback`) and `prepareAddLiquidity{ExactShares,Weighted}Calldata` supporting `"direct"`, `"native"`, `"erc4626Asset"`, and `"nativeErc4626Asset"` per side/leg (including `sharesPullAmount` and `(native, erc4626Asset)` via `wrapETH`).
- **`MetricOmmPoolLiquidityZap` support** — `MetricOmmPoolLiquidityZapAbi`, `ChainAddresses.liquidityZap` (`0xAAA7a405C7b357970361995C1061634e4df8E569` on all 12 chains), `MAX_ZAP_WEIGHT_SUM`, `buildZapWeights`, `buildZapInParams`, `encodeZapInCalldata`, `encodeZapInThisPayerCalldata`, `encodeEstimateZapSwapCalldata`, `prepareZapInSupportingNativePaymentCalldata`, composable `prepareZapInCalldata` (supporting `"direct"`, `"native"`, `"erc4626Asset"`, and `"nativeErc4626Asset"` per leg), `resolveLiquidityZapAddress`, `estimateZapSwap`, and `simulateZapIn`.
- **Zap `allowFailure`** — `prepareZapInCalldata({ allowFailure: true })` wraps the zap in `MetricOmmPoolLiquidityZap.sequence`, so a failing zap soft-fails instead of reverting the transaction. A `refundETH` step runs after the zap whether it succeeded or failed, returning unspent `msg.value` to the sender. Pass the gas limit explicitly: estimate the same zap with `allowFailure: false` and add a buffer, because estimating the soft-failing calldata can settle on a limit at which the zap runs out of gas and deposits nothing.
- **`ChainAddresses.extensions.binShareCapExtension`** — `0x84fb7d80bD71766033D7a3BE5bDA6795E12800E9` on all 12 chains, and `BinShareCapExtensionAbi` exported from the package root and `/abis`.
- **Docs** — HOW_TO recipes for ERC-4626 swaps, ERC-4626 liquidity adds and zaps, generated from tested `examples/*.ts`.

### Fixed (since `0.9.0-alpha.0`)

- **Unspent ERC-4626 swap input** — exact-input swaps with `erc4626Asset` or `nativeErc4626Asset` input now return unused vault shares, as the underlying asset or ETH, to `refundRecipient`. A single-hop swap can stop early at `priceLimitX64` or when the pool runs out of liquidity; the alpha left the remaining shares on the router, where the next caller could take them. Exact-output swaps already did this.
- **ETH left on the zap, router or adder** — inside `multicall` and `sequence` these contracts do not reject unused `msg.value`, so ETH sent with a call that did not spend it stayed behind for the next caller to take. A soft-failing zap now runs `refundETH` after both success and failure (the alpha ran it only on failure with a native leg). ERC-4626 zap and liquidity-add multicalls, and every multicall the swap settlement builders emit, now end with `refundETH` unless they already include it.
- **Input refunds before output redemption** — swap settlement now returns unspent ERC-4626 input before redeeming the output. Redemption and `sweepToken` act on the router's whole balance, so when the output vault's underlying is the input vault share token, the alpha swept the unspent input to the output recipient and counted it toward the output minimum. Routes that start and end in the same token with ERC-4626 input settlement are rejected.
- **Fallback token overrides** — a `fallback.tokenOut` that the output settlement cannot consume is rejected: anything but WETH for native output, and anything but the pool's output token when the fallback trades vault shares into a vault redemption. The alpha let such a fallback succeed with nothing sent to the recipient and the whole output left on the router. With `tradesVaultShares` and ERC-4626 input, `fallback.tokenIn` must be the pool's input vault.
- **Fallback output minimum** — with `tradesVaultShares: true` and native output, `fallback.amountOutMinimum` now sets the `unwrapWETH9` minimum, as it already did without `tradesVaultShares`. The alpha used `output.amountOutMinimum` there instead.
- **Fallback token resolution** — a `nativeErc4626Asset` output uses `output.asset` as the fallback's output token when neither `chainId` nor `wrappedNative` is given.
- **Fallback native refund** — `externalSwap` no longer requests a native refund when `fallback.tokenIn` overrides the input to a token that is not wrapped native. The router rejects that combination, so the fallback always reverted. With `native` input, the pool's input token counts as wrapped native, so an explicit WETH `fallback.tokenIn` still gets a native refund without `chainId` or `wrappedNative`.
- **Validation** — a negative `wethPullAmount` now throws in the swap, liquidity-add and zap builders, as a negative `sharesPullAmount` already did.
- **Package metadata** — `repository.url` points to `Metricxyz/sdk`, and the published package includes `CHANGELOG.md`.

## [0.8.0] - 2026-12-09

### Changed

- **`ChainAddresses.anchoredProviderFactory`** — now the new AnchoredProviderFactory `0x68c719EfA61e067330cCBBA648BD1310E79e4399` on every chain except Elysium (still `null`).
- **`ChainAddresses.immutableAppPoolHelper`** — now `0xe546fFb5D6F50A5a2Cc4AF8820110405384eaB37`, bound to the new factory, on every chain except Elysium (still `null`). This includes X Layer, where it was `null`. It only accepts providers from the new factory; pools whose providers come from the previous factory must use `legacyAppVersions[1]` or `getImmutableAppPoolHelperForFactory`.

### Added

- **`ChainAddresses.legacyAppVersions`** — earlier APP pairs keyed by version (`LegacyAppVersion`: `immutableAppPoolHelper`, `anchoredProviderFactory`). Version 1 is the previous pair (`0xD993832465F58306EDa8F35D2d10A2B4bCF0C7FB` / `0xb0eAE19259500Ac4Ca59b9a5cb8cDB2Da8076F0A`) used by existing pools; `{}` on Elysium.
- **`getImmutableAppPoolHelperForFactory(chainId, anchoredProviderFactory)`** — returns the helper that accepts that factory's providers, current or legacy; `undefined` when the factory is not bundled for the chain.

## [0.7.5] - 2026-12-03

### Fixed

- **`buildExactInputSingleParams` / `buildExactOutputSingleParams`** — return `extensionData: "0x"` when none is given, so their output can be passed straight to `MetricOmmSimpleRouterAbi` with viem's `writeContract`. Previously `extensionData` was `undefined` and encoding threw `Cannot read properties of undefined (reading 'length')`.
- **`registerPool`, `createPool`, `createPoolViaImmutableAppPoolHelper`, `collectFactoryFees`** — sign with the wallet client's own account when it is `account`. With a local signer (`privateKeyToAccount`), they previously sent an unsigned `eth_sendTransaction`, which RPCs reject (`Unknown account` / `Missing or invalid parameters`).
- **README / HOW_TO examples** — corrected examples that failed against 0.7.4: single-hop swap via the router ABI, remove liquidity (percentage builder, tuple result, `encodeRemoveLiquidityCalldata`), weighted and exact-shares adds with fixed bins outside narrow pools' range, and the stop-loss extension address (`addresses.extensions.oracleValueStopLossExtension`).

### Added

- **Tested doc examples** — README and HOW_TO code blocks are generated from `examples/*.ts`, which run against a locally deployed protocol in `npm test` (or are typechecked). `npm run docs:sync` regenerates the docs; `npm run verify` fails when they drift.
- **Docs: pools that receive their price with the trade** — why live quotes, param builders, `getQuote` and swap simulations revert between trades on such pools.

### Changed

- **README / HOW_TO restructured** — the README is now install, a quick start, a task map, addresses and development; every recipe lives once in HOW_TO.md with the inputs it needs. Corrected stale claims: the periphery pin, `quoterAddress` being optional, `createPool`'s `account` argument, allowlists configured through extensions, removals needing the owner rather than an approval, and the weighted builder already returning cursor bounds.
- **JSDoc** — fixed the `buildAddLiquidityExactSharesParamsFromBinTargets` example (it did not compile), the remove-flow summary in the liquidity module, `curBinDistFromProvidedPricePercent` (a percent, not E6) and the swap builders' unused `wrappedNative` field.

## [0.7.4] - 2026-11-19

### Added

- **X Layer support** — `ChainId.XLAYER` (chain ID 196) with the shared protocol addresses and WOKB (`0xe538905cf8410324e03A5A23C1c177a474D59b2b`) as `wrappedNative`. `anchoredProviderFactory` is the shared `0xb0eAE19259500Ac4Ca59b9a5cb8cDB2Da8076F0A`; `immutableAppPoolHelper` is `null`, as it is not deployed on X Layer.

## [0.7.3] - 2026-11-17

### Changed

- **`recommendedMinimalOperationalLiquidity`** — invalid `token0PriceUsd`, `token1PriceUsd` or `targetValueUsd` errors now name the field instead of `currentPrice`. Docs note it is meant for `OracleValueStopLossExtension` pools.

## [0.7.2] - 2026-11-17

### Added

- **`recommendedMinimalOperationalLiquidity`** — recommends a `minimalOperationalLiquidity` worth at least a target USD value when minted into an empty bin on either side, never below `computeMinimumOperationalLiquidity`. Takes the initial scaled amounts, each token's USD price and decimals, and an optional `targetValueUsd` (defaults to `MINIMAL_OPERATIONAL_LIQUIDITY_VALUE_USD`, $10). Token decimals only change the result when one exceeds 18, which raises the pool's internal decimals.

## [0.7.1] - 2026-11-04

### Changed

- **`ChainAddresses.dataProvider`** — `MetricOmmPoolDataProvider` redeployed at `0x9BB15FE2B214E37d19A6c59eE7B132e787FdfB2a` on every bundled chain. README deployed-addresses table updated to match.

## [0.7.0] - 2026-10-30

### Added

- **Elysium support** — `ChainId.ELYSIUM` (chain ID 99901) with the shared protocol addresses and WHYPE (`0xbA876237B0F021A6c6D852d6c26E107997cC5E81`) as `wrappedNative`.

### Changed

- **`ChainAddresses.immutableAppPoolHelper` / `anchoredProviderFactory`** — now `Address | null`; both are `null` on Elysium, where the APP contracts are not deployed. Callers must handle `null` before using them.

## [0.6.8] - 2026-10-29

### Changed

- **`ChainAddresses.liquidityAdder`** — `MetricOmmPoolLiquidityAdder` redeployed at `0xfFc65b3bef0544B2dbFa40dEea02C61F60397958` on every bundled chain, with `nonReentrant` on every `addLiquidity*` entry point (metric-periphery#68). The ABI is unchanged; README deployed-addresses table updated to match.
- **Periphery** — pinned `ac20306598840275ea7277527196a888e46dbab9` to match `metric-deploy/versions.env`. Regenerated ABIs drop the never-thrown `InvalidPriceLimitForDirection` error from `MetricOmmSimpleRouterAbi` and `MetricOmmSwapQuoterAbi`.

## [0.6.7] - 2026-10-15

### Fixed

- **README** — deployed-addresses table now lists the redeployed `MetricOmmPoolLiquidityAdder` at `0x49A0dcb8dBD304B80aA475026cC558d4baE54382`.

## [0.6.6] - 2026-10-15

### Changed

- **`ChainAddresses.LiquidityAdder`** — `MetricOmmLiquidityAdder` redeployed at `0x49A0dcb8dBD304B80aA475026cC558d4baE54382` on every bundled chain.

## [0.6.5] - 2026-10-13

### Changed

- **Live quotes on paused pools** — `quoteLiveExactInSingle`, `quoteLiveExactOutSingle`, `quoteLiveExactIn` and `quoteLiveExactOut` now reject when any pool on the route has a non-zero pause level, instead of returning a quote whose swap would revert. The error decodes as the quoter's `PoolPaused(pool, pauseLevel)` (`errorName === "PoolPaused"`) and names the paused hop. Hypothetical quotes are unchanged. Requires the new bundled quoter (or a `quoterAddress` deployed from the pinned periphery commit); older quoter deployments keep quoting paused pools.
- **Periphery** — pinned `02096b572fe349a8887b52f06702ed3b4db7836b` (metric-periphery#64) and regenerated the quoter ABI with `PoolPaused(address,uint8)`.
- **Deployments** — `quoter` is now `0x3B9ea79f482094323d06064E637a7F4528560fcb` on all ten bundled chains, deployed from that commit.

## [0.6.4] - 2026-10-13

### Changed

- **`ChainAddresses.quoter`** — `MetricOmmSwapQuoter` redeployed at `0x3B9ea79f482094323d06064E637a7F4528560fcb` on every bundled chain.

## [0.6.3] - 2026-10-09

### Added

- **`unpackPoolBins(nonNegativeBinDataArray, negativeBinDataArray)`** — decodes `PoolCreated`'s packed bin arrays into one `PoolBin[]` (`binIdx`, `lengthE6`, `addFeeBuyE6`, `addFeeSellE6`) in ascending bin order. Each side ends at its first zero-length bin, as the factory reads it.
- **`unpackBinDataArray(words)`** — the single-side decoder behind it, accepting `bigint` or `0x`-hex words.
- **`PoolBin`** type.

### Fixed

- **Weighted liquidity previews** — `scaleWeightedPoolDeltasToFitCaps` now applies the LiquidityAdder's one-base-unit-per-bin rounding reserve before scaling shares. This prevents overstated previews and detects shares that the reserve rounds to zero, while preserving the caller's original token caps and weights.

## [0.6.2] - 2026-10-07

### Added

- **Pool creation via `ImmutableAppPoolHelper`** — `createPoolViaImmutableAppPoolHelper` and `encodeCreatePoolViaImmutableAppPoolHelperCalldata` create a pool through the helper, which overrides its bid/ask/reference asymmetry beyond the factory's creation cap. They take the same `CreatePoolFactoryParams` as `createPool` plus the override value; the price provider must come from the AnchoredProviderFactory and `priceProviderTimelock` must be `maxUint256`.
- **`ImmutableAppPoolHelperAbi`** and `ChainAddresses.immutableAppPoolHelper` — `0xD993832465F58306EDa8F35D2d10A2B4bCF0C7FB` on every bundled chain.
- **`ChainAddresses.anchoredProviderFactory`** — the APP factory hardcoded in the helper, `0xb0eAE19259500Ac4Ca59b9a5cb8cDB2Da8076F0A` on every bundled chain.

## [0.6.1] - 2026-10-05

### Breaking changes

- **Total-amount liquidity add removed** — `buildModifyLiquidityArgsForUniformAdditionWithTotalTokenAmount` and its params type are removed. Its off-chain calibration could return a source cap slightly above the budget, so a Max deposit failed. Use `buildAddLiquidityWeightedParams` with `encodeAddLiquidityWeightedSelfCalldata`; the LiquidityAdder sizes the deposit on-chain to fit the caps.

- **Cursor bounds in oracle-distance space** — `prepareLiquidityCursorBounds` and `computeLiquidityCursorBounds` take `maxOracleDistanceChangePercent` (largest change in the pool price's distance from the oracle, in percent of price) instead of `maximalCursorMovement`; `computeLiquidityCursorBounds` now takes one params object including the pool's bin range and `binLengthsE6`. `cursorMovementToPositionDelta` is removed.

### Added

- **`buildAddLiquidityWeightedParams`** — builds `addLiquidityWeighted` arguments from bins, optional value weights, token caps and `maxOracleDistanceChangePercent` (cursor bounds replace the spec-amount buffer for this flow).

## [0.6.0] - 2026-09-29

Stable release of `0.6.0-rc.0`; no changes since the release candidate.

## [0.6.0-rc.0] - 2026-09-28

### Breaking changes

- **Router deployment** — `simpleRouter` is now `0x02201E6f13c41506c7Bb635d7543F98826229aB7` on every bundled chain (was `0x1Fd28cF3Cd95F58480A7c64b8696Cb6bA7720910` on Ethereum and `0x3c6c4fC94f1493b9d76C5e4C4CdEdB444D3CC0A2` elsewhere). `externalSwapExecutor` is now required on `ChainAddresses` and set to `0x578C80DeC5D4Aa1F2879985e6e8d91Fc268e4AC2` on every chain. Applications must update their transaction and approval targets.
- **Router ABI** — `DeadlineExpired` is removed; expired external swaps revert with `TransactionExpired`.

### Added

- **Sequence step failures** — the router ABI includes `SequenceStepFailed(caller, index, reason)`, emitted when a step fails without reverting the sequence.

### Changed

- **Periphery** — pinned `ed58520348f2eb05ba1903145c0a91f69cd0afde` and regenerated the router ABI.

## [0.6.0-alpha.1] - 2026-09-22

### Breaking changes

- **Native swap helpers** — `prepareExact{Input,Output}{,Single}{SupportingNativePayment,AndUnwrap}Calldata` now require final `chainId` and `wrappedNative` arguments. Pass `chainId, null` to resolve and validate the wrapped-native token, or `null, null` to explicitly skip validation.

### Added

- **Router sequences** — encode ordered router calls with configurable success/failure policies. Results and `SequenceFailed` preserve per-step return/revert data and statuses (`NOT_EXECUTED`, `SUCCESS`, `FAILURE`).
- **External swaps** — encode swaps through an external executor, with native-payment and output-unwrap helpers. Caller-funded swaps automatically refund unused input; native-payment helpers request ETH refunds. External routes can deliver output directly to the settlement recipient or through the executor, which cannot be the final recipient.
- **External swap fallback** — compose a primary router swap and an external fallback as two multicalls in a sequence, including exact-input/output, single-hop/multihop, native-payment, and unwrap variants. Both revert reasons remain available if both branches fail. Fallback params infer the swap shape and reject mixed amount or token fields.
- **Router-funded external swaps** — optional `payerIsRouter` and `refundAsNative` encoder arguments, plus `encodeSweepTokenCalldata` for atomic cleanup of retained router funds.

### Changed

- **Periphery** — pinned `f10fd9db1a447414b164fa4d7331a088f61d3154` and regenerated the router ABI for sequences and external swaps.
- **Ethereum deployment** — updated `simpleRouter` to `0x1Fd28cF3Cd95F58480A7c64b8696Cb6bA7720910` and exposed its bound executor as optional `externalSwapExecutor` (`0xFAf77585aC2FbD6777Baca30c1dB99ce8Bca3248`). Other chains retain their existing routers and return no executor. Calldata builders still take addresses explicitly; applications must update their transaction and approval targets.

### Fixed

- **Native token validation** — malformed input/output addresses produce the same wrapped-native validation message as mismatched tokens.

## [0.5.2] - 2026-09-15

### Fixed

- **Live oracle quotes** — single-hop and multihop exact-input/output quotes use a zero-address `eth_call` origin so attributed price providers can be read outside an active pool swap. Trade sender/recipient arguments and hypothetical quote callers are preserved. Actual swaps still require normal wallet simulation and oracle registration.

### Changed

- **Contract sources** — bumped `metricPeripheryRef` to `f92a958c75c01ebef62a9e749ab037f6b813cf21`, which includes the current-bin liquidity-depth fix and pins Metric Core `d4d0e2a3a7d690fdfed9829239e5ec3d8c4c9575`, including the bid/ask/reference asymmetry precision fix.
- **Contract ABIs** — regenerated the pool and factory interfaces for pending fee payouts and oversized liquidity-share validation.
- **Deployments** — replaced the shared Core, Periphery, and extension addresses with the September 15 deployment set on all ten supported chains.

## [0.5.1] - 2026-09-11

> Sender-aware quoting and matching periphery deployment.

### Added

- **Sender-aware quotes** — `sender` param on all single-hop and multi-hop quote and swap-build helpers (`quoteLiveExactIn(Single)`, `quoteLiveExactOut(Single)`, `quoteHypotheticalExactInput(Single)`, `quoteHypotheticalExactOutput(Single)`, `buildExactInput(Single)Params`, `buildExactOutput(Single)Params`); the address forwarded to swap extensions, defaulting to `recipient` when omitted.

### Changed

- **Periphery ref** — bumped `metricPeripheryRef` to `e7ec0c89128980a4fad8da9d07c109f6b9640257` to match the updated quoter/pool ABIs.

## [0.5.0] - 2026-08-29

> Align the SDK with the latest Metric OMM protocol, expand bundled deployments to ten chains, and ship as a single v1 package.
>
> Package: **@metric.xyz/metric-omm-sdk-v1** `0.5.0`. **@metric.xyz/metric-omm-sdk** stays frozen at `0.4.6`.

### Added

- **Packed event decoding** — unpack `Swap` and `BinSwapped` packed words (`unpackSwapEvent`, `unpackBinSwappedEvent`, and related helpers).
- **Stop-loss-compatible pool setup** — `recommendedInitialScaledAmounts` derives initial scaled token amounts; `computeMinimumOperationalLiquidity` sizes `minimalOperationalLiquidity`.
- **Create-pool controls** — protocol fees, `bidAskRefAsymmetryX8` (reject 0; `DISABLED_BID_ASK_REF_ASYMMETRY_X8` disables the check), and updated factory field names (`initialScaledAmount{0,1}PerE18Shares`).
- **Allow-all extension admin** — `encodeSetAllowAllDepositorsCalldata` / `encodeSetAllowAllSwappersCalldata`.
- **Ten-chain addresses** — Ethereum, Base, Arbitrum, Avalanche, BNB, Polygon, MegaETH, HyperEVM, Monad, Robinhood (shared CREATE2 protocol addresses).

### Changed

- **Protocol ABIs and helpers** — liquidity adder cursor bounds, hypothetical quotes take reference prices, slot0 includes `bidAskRefAsymmetryX8`, stop-loss decay uses E18, weighted adds require explicit cursor bounds.
- **Percentage removal** — default scan uses the pool's real bin range; position-share range reads are chunked.
- **Repo flattened** — v1-only package at the repo root; v0 and the combined `@metric.xyz/metric-omm-sdk` wrapper removed. Install `@metric.xyz/metric-omm-sdk-v1` directly.

### Fixed

- **Factory native fee collection** — `collectFactoryFees` calls `collectEth` (correct ABI name).
- **`init:submodules` on a moved checkout** — detect dangling `@metric/core` symlink with `lstatSync` and re-link instead of failing with `EEXIST`.

## [0.4.6] - 2026-08-04

> OracleValueStopLoss helpers for front ends: detect whether any pool bin is stop-loss breached and estimate when trading may resume via watermark decay.
>
> Packages: **@metric.xyz/metric-omm-sdk-v1** `0.4.6`, **@metric.xyz/metric-omm-sdk** `0.4.6`. **@metric.xyz/metric-omm-sdk-v0** unchanged.

### Added — SDK (v1)

- **Oracle stop-loss any-bin status** — `getOracleStopLossAnyBinStatus` loads config, bin balances, and current high watermarks, then evaluates breaches for every non-empty bin in `[lowestBin, highestBin]`. Returns `isAnyBinStopLossBreached`, per-bin directional flags (`blocksZeroForOne` / `blocksOneForZero`), and `secondsUntil*Resumes` decay estimates. Pure helpers: `evaluateOracleStopLoss`, `computeOracleStopLossMetrics`, `isStopLossMetricBreached`, `secondsUntilStopLossClears`, `decayedHighWatermark`, `stopLossThreshold`. Callers supply oracle bid/ask (must match the pool price provider at the same block). A swap is blocked only if a bin on its path is breached — use per-bin flags for path-aware UI, not only the any-bin boolean.

## [0.4.5] - 2026-07-14

> New V1 deployment addresses on Ethereum, Base, Robinhood, and HyperEVM.
> V0 adds Robinhood deployment.

> Packages: **@nradko/metric-omm-sdk-v1** `0.4.5`, **@nradko/metric-omm-sdk** `0.4.5`, **@nradko/metric-omm-sdk-v0** `0.1.2`.

### Added — SDK (v0)

- **Robinhood (4663)** — bundled factory, deployer, router, state view, and WETH addresses in `ADDRESSES`.

### Changed — SDK (v1)

- **Bundled addresses** — protocol deployment table updated on Ethereum, Base, Robinhood, and HyperEVM (CREATE2 — same protocol addresses on all four chains; wrapped native differs per chain).

## [0.4.4] - 2026-07-08

> Native ETH liquidity adds and weighted-add cursor-bound helpers. New CREATE2 deployment addresses on Ethereum and Base.
>
> Pinned upstream: **metric-periphery** `d210a84daf694c52a591d371ceb9b82cece0f79f`.
>
> Packages: **@nradko/metric-omm-sdk-v1** `0.4.4`, **@nradko/metric-omm-sdk** `0.4.4`. **@nradko/metric-omm-sdk-v0** stays at `0.1.1`.

### Added — SDK (v1)

- **Native ETH liquidity add (add only)** — `prepareAddLiquidity*SupportingNativePaymentCalldata` multicalls `[addLiquidity…, refundETH]` on LiquidityAdder. Set `msg.value` for the WETH pool leg; surplus ETH is refunded. Self variants credit `(msg.sender, salt)`; WithOwner variants credit `(owner, salt)`. No native-ETH remove path.

- **Liquidity cursor bounds** — weighted adds (`encodeAddLiquidityWeighted*`) require `minimalCurBin`, `minimalPosition`, `maximalCurBin`, `maximalPosition`. The pool **cursor** is its current price position: `(curBinIdx, curPosInBin)` from `slot0`. LiquidityAdder checks at execution that the cursor is still inside these bounds.
  - **Use case:** you quote or plan a weighted add off-chain while the cursor is at A; before your tx lands, swaps can move the cursor. Bounds let you allow a small tolerated drift (e.g. `maximalCursorMovement: 0.25` = ±25% of `MAX_UINT104` positions, summed across bins) instead of disabling the check entirely.
  - **Prepare:** `prepareLiquidityCursorBounds({ publicClient, pool, maximalCursorMovement })` reads the live cursor and returns bounds to spread into `encodeAddLiquidityWeighted*`. Pure helpers: `computeLiquidityCursorBounds`, `cursorMovementToPositionDelta`. Use `UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS` to skip the check.

### Changed — SDK (v1)

- Bundled Ethereum/Base deployment addresses updated.
- `encodeMulticallCalldata` / `encodeRefundETHCalldata` / `encodeUnwrapWETH9Calldata` moved to `peripheryPayments/` (shared by router and liquidity).

## [0.4.3] - 2026-06-25

> Breaking vs `0.4.2` on native ETH helpers and route API types. Updates deployment addresses and removes the separate StateView lens.
>
> Pinned upstream: **metric-periphery** `e161cb0b1b301395c631197f3c7d5c205a8b4d48` (core via periphery `lib/metric-core`).
>
> Packages: **@nradko/metric-omm-sdk-v1** `0.4.3`, **@nradko/metric-omm-sdk** `0.4.3`. **@nradko/metric-omm-sdk-v0** stays at `0.1.1`.

### Added — SDK (v1)

- **Native ETH exact-output** — `prepareExactOutputSingleSupportingNativePaymentCalldata`, `prepareExactOutputSupportingNativePaymentCalldata`, `prepareExactOutputSingleAndUnwrapCalldata`, and `prepareExactOutputAndUnwrapCalldata`.
- **Route API exact-out** — `prepareExactOutputFromRoute` maps `exact_out` `POST /public/v1/evm/:chain_id/route` responses to `ExactOutputSingleParams` or `ExactOutputParams`.
- **Route API types** — `TradeType`, nested `routes[]` on `RouteResponse`, and `RouteOptionResponse` aligned with the current wire contract.

### Breaking — SDK (v1)

- **Native ETH helper rename** — `prepareExactInputSingleFromNativeCalldata` → `prepareExactInputSingleSupportingNativePaymentCalldata`, `prepareExactInputFromNativeCalldata` → `prepareExactInputSupportingNativePaymentCalldata`, `prepareExactInputSingleToNativeCalldata` → `prepareExactInputSingleAndUnwrapCalldata`, `prepareExactInputToNativeCalldata` → `prepareExactInputAndUnwrapCalldata`, and exact-output variants (`prepareExactOutput*SupportingNativePaymentCalldata` / `prepareExactOutput*AndUnwrapCalldata`).
- **Native ETH return type** — helpers return `Hex` calldata only; removed `PreparedSwapTransaction` and bundled `value` — set `msg.value` on the transaction yourself.
- **Native ETH unwrap recipient** — removed `ethRecipient` option; ETH is sent to `params.recipient`.
- **Route API response shape** — top-level `expectedAmountOut` removed; use `amountOut`. Paths live under `routes[]`; each option carries `tradeType`, `amountIn`, and `amountOut`.
- **ChainAddresses** — `stateView` removed; use `dataProvider` for all pool reads (`slot0`, bins, position shares).
- **Removed exports** — `MetricOmmPoolStateViewAbi`, `getPositionBinSharesFromStateView`.
- **Bundled deployment addresses** — LiquidityAdder, DataProvider, SimpleRouter, SwapQuoter, and all four extensions updated on Ethereum mainnet and Base.

### Changed — SDK (v1)

- **Router utils** — `encodeMulticallCalldata`, `encodeRefundETHCalldata`, and `encodeUnwrapWETH9Calldata` live in `router/utils.ts` (re-exported from the package root).
- **Route API mapping** — `prepareExactInputFromRoute` reads from `routes[0]`; rejects split routes and partial fills; validates `tradeType` per direction.
- **SwapQuoter address** — `addresses.quoter` is no longer a zero placeholder.

## [0.4.2] - 2026-06-24

> Compatible with `0.4.0` swap and quote APIs. Adds native ETH swap multicall helpers and Oracle route-to-swap conversion.
>
> Pinned upstream: **metric-periphery** `e161cb0b1b301395c631197f3c7d5c205a8b4d48` (core via periphery `lib/metric-core`).
>
> Packages: **@nradko/metric-omm-sdk-v1** `0.4.2`, **@nradko/metric-omm-sdk** `0.4.2`. **@nradko/metric-omm-sdk-v0** stays at `0.1.1`.

### Added — SDK (v1)

- **Native ETH swaps** — `prepareExactInputSingleSupportingNativePaymentCalldata`, `prepareExactInputSupportingNativePaymentCalldata`, `prepareExactInputSingleAndUnwrapCalldata`, `prepareExactInputAndUnwrapCalldata`, and exact-output variants (`prepareExactOutput*SupportingNativePaymentCalldata` / `prepareExactOutput*AndUnwrapCalldata`); low-level `encodeMulticallCalldata`, `encodeRefundETHCalldata`, `encodeUnwrapWETH9Calldata`.
- **Oracle route integration** — `prepareExactInputFromRoute` maps `POST /public/v1/evm/:chain_id/route` responses to `ExactInputSingleParams` or `ExactInputParams` (direct and one-hop routes).
- **Tests** — native swap Hardhat E2E (`native-swap-e2e.test.ts`), native multicall unit tests, and route-response mapping tests.

### Changed — SDK (v1)

- Synced ABIs from pinned **metric-periphery** `e161cb0b1b301395c631197f3c7d5c205a8b4d48` (SimpleRouter and SwapQuoter updates for mixed native/WETH payments).
- Expanded JSDoc on swap, multihop swap, and liquidity builder modules.

### Changed — packaging

- **Install lifecycle** — removed `prepare` and `postinstall` scripts so `npm install` runs no SDK scripts for consumers.
- **Periphery checkout** — `@metric/periphery` is cloned via `init-submodules.mjs` (maintainer `setup:contracts` flow) instead of an npm git devDependency.
- **Verify scripts** — skip redundant `npm ci` when `node_modules` already exists; v1 `verify` runs `init-submodules` before tests.

## [0.4.0] - 2026-06-18

> **NOT backward compatible with `0.3.0`.** Swaps and quotes move from **MetricOmmPoolSwapper** to **MetricOmmSimpleRouter** + **MetricOmmSwapQuoter**. Bundled Ethereum and Base deployment addresses changed.
>
> Pinned upstream: **metric-periphery** `fc7c947507ec465af950add2263507db2f3ff904` (core via periphery `lib/metric-core`).
>
> Packages: **@nradko/metric-omm-sdk-v1** `0.4.0`, **@nradko/metric-omm-sdk** `0.4.0`. **@nradko/metric-omm-sdk-v0** stays at `0.1.1`.

### Why this breaks compatibility with `0.3.0`

- **Swap entrypoint** — `addresses.swapper` removed; use `addresses.simpleRouter` with `exactInputSingle` / `exactOutputSingle` (single hop) or `exactInput` / `exactOutput` (multihop).
- **Quotes** — `quoteSwap` and Swapper-aligned builders removed; use **MetricOmmSwapQuoter** via `quoteLiveExactInSingle`, `quoteLiveExactOutSingle`, and multihop `quoteLiveExactIn` / `quoteLiveExactOut` (plus hypothetical variants).
- **ABIs** — `MetricOmmPoolSwapperAbi` and `PriceProviderUiAbi` removed; added `MetricOmmSimpleRouterAbi`, `MetricOmmSwapQuoterAbi`, `MetricOmmPoolStateViewAbi`, `OracleProviderAbi`.
- **Deployment addresses** — new CREATE2 bundle on Ethereum mainnet and Base (factory, deployer, liquidity adder, data provider, simple router, extensions).

### Added — SDK (v1)

- **Quoter module** — live and hypothetical single-hop and multihop quotes via `simulateContract`.
- **SimpleRouter module** — `buildExactInputSingleParams`, `buildExactInputParams`, calldata encoders, and slippage helpers for single- and multi-hop swaps.
- **Swap path helpers** — `resolveSwapPath` derives `zeroForOneBitMap` from pool immutables and token path.
- **Oracle registry** — `getPoolOracleStatus`, `registerPool`, and related reads for providers-oracle pool registration.
- **Tests** — two-hop path quote/swap parity, oracle registry unit and e2e tests.

### Breaking — SDK (v1)

- **`ChainAddresses`** — `swapper` replaced by `simpleRouter` and `quoter`.
- **Router exports** — removed Swapper builders (`buildArgsAndExpectedAmountsForSwap*`, `encodeSwapExact*`, `quoteSwap`, etc.).
- **Bundled addresses** — protocol deployment table updated for Ethereum and Base.

### Changed — SDK (v1)

- Synced ABIs from pinned **metric-periphery** `fc7c947507ec465af950add2263507db2f3ff904`.
- Hardhat `npmFilesToBuild` compiles SimpleRouter, SwapQuoter, and PoolStateView from periphery.
- Test harness deploys SimpleRouter and SwapQuoter instead of PoolSwapper.

## [0.3.0] - 2026-06-16

> **NOT backward compatible with `0.2.0`.** This release tracks the **extensions** rename in **metric-core** and **metric-periphery** (successor to the hooks-era `0.2.0` pin). Field names, factory pool-creation params, and immutables layout changed again.
>
> Pinned upstream: **metric-periphery** `cc8fef9781fba405cfd1945fe6bf49a00da132bb` (core via periphery `lib/metric-core`).
>
> Package: **@nradko/metric-omm-sdk-v1** `0.3.0`.

### Why this breaks compatibility with `0.2.0`

The hooks model was replaced by **extensions**: standalone periphery contracts (`DepositAllowlistExtension`, `SwapAllowlistExtension`, `PriceVelocityGuardExtension`, `OracleValueStopLossExtension`) configured per pool at creation.

- **`hookData` → `extensionData`** on pool swap/add/remove, Swapper, LiquidityAdder, and DataProvider quote paths.
- **Pool creation** — `hooks` / `hooksPermissions` replaced by `extensions[]`, `ExtensionOrders`, and `extensionInitData[]`.
- **Pool immutables** — single `hooks` + `hooksPermissions` replaced by `extension1…extension7` and six packed order fields.
- **`addLiquidityWeighted`** — LiquidityAdder overloads gained bin-position bound args (`minimalCurBin`, `minimalPosition`, `maximalCurBin`, `maximalPosition`).

Calldata and types from `0.2.0` must be audited and updated.

### Added — SDK (v1)

- **Extension module** — `encodeExtensionOrder`, `buildExtensionOrders`, `EMPTY_EXTENSION_DATA`, `EMPTY_EXTENSION_ORDERS`.
- **Initialize encoders** — `EMPTY_EXTENSION_INIT_DATA`, `encodeOracleStopLossInitData`.
- **Admin calldata encoders** for DepositAllowlist, SwapAllowlist, PriceVelocityGuard, and OracleValueStopLoss (propose / execute / cancel).
- **Extension ABIs** exported from `@nradko/metric-omm-sdk-v1/abis`.
- **Tests** — extension order packing, init encoding, admin encode parity, pool create with extensions, deposit/swap allowlist E2E.

### Breaking — SDK (v1)

- **`CreatePoolFactoryParams`** — `extensions`, `extensionOrders`, `extensionInitData` replace `hooks` / `hookOrders` / `hookInitData`.
- **`PoolImmutables`** — `extensions` (`PoolExtensions`) and `extensionOrders` replace `hooks` / `hooksPermissions`; removed `maxDriftE8` / `maxDriftDecayPerSecondE8`.
- **Swap and liquidity encoders** — `extensionData` replaces `hookData`.
- **`encodeAddLiquidityWeighted*`** — append bin-position bound args (defaults: no bounds).

### Changed — SDK (v1)

- Synced ABIs from pinned **metric-periphery** `cc8fef9781fba405cfd1945fe6bf49a00da132bb`.
- Liquidity encoders resolve correct LiquidityAdder overloads by input arity.
- Hardhat `npmFilesToBuild` and `sync-abis.mjs` include the four periphery extension contracts.

### Not wrapped by this SDK yet

- **metric-periphery** `MetricOmmSimpleRouter` (single- and multi-hop exact-input/output swaps).

## [0.2.0] - 2026-06-08

> **NOT backward compatible.** This release tracks a hooks-era **metric-core** and **metric-periphery** upgrade. On-chain ABIs changed in ways that break existing integrators at both the **smart-contract** and **SDK** level. Do not assume calldata, selectors, immutables layout, or factory read paths from `0.1.x` still work.
>
> Pinned upstream: **metric-core** `bc0fe2be62468d040aff73e78cad1ef3805c4d33`, **metric-periphery** `64c336d97c78b2c59c86caed91f210e4753d8f88`.
>
> Packages: **@nradko/metric-omm-sdk-v1** `0.2.0`, **@nradko/metric-omm-sdk** `0.2.0` (v1 namespace only). **@nradko/metric-omm-sdk-v0** stays at `0.1.1`.

### Why this breaks compatibility

The primary break is a **change to `MetricOmmPool` function signatures** in **metric-core**. To support optional per-pool hooks, the single `bytes data` argument on liquidity and swap actions was split into two distinct payloads:

- **`callbackData`** — passed to `metricOmmSwapCallback` / `metricOmmModifyLiquidityCallback` (token payment flow, same role the old `data` had).
- **`hookData`** — passed to `IMetricOmmHooks` (`beforeSwap`, `afterSwap`, `beforeAddLiquidity`, etc.); opaque to the pool except forwarding.

Because the argument count and names changed, **function selectors changed**. Calldata encoded for pre-hooks `0.1.x` pools will not decode correctly on hooks-era pools and will revert (or hit the wrong function if a stale ABI is used).

**Example — `MetricOmmPool.swap`:**

```solidity
// Pre-hooks (0.1.x) — one bytes arg
swap(
  address recipient,
  bool zeroForOne,
  int128 amountSpecified,
  uint128 priceLimitX64,
  bytes calldata data          // -> metricOmmSwapCallback
)

// Hooks era (0.2.0) — two bytes args; different selector
swap(
  address recipient,
  bool zeroForOne,
  int128 amountSpecified,
  uint128 priceLimitX64,
  bytes calldata callbackData, // -> metricOmmSwapCallback
  bytes calldata hookData      // -> IMetricOmmHooks beforeSwap / afterSwap
)
```

A Swapper that previously ABI-encoded five logical swap fields now must append `hookData` as a sixth encoded argument. Passing the old five-arg calldata against a new pool is invalid. Passing hook payload in `callbackData` (old habit) will break the callback path; passing it only in `callbackData` and leaving `hookData` empty will skip hook gates on pools that require hook data.

The same split applies to **`addLiquidity`** (`callbackData` + `hookData`). **`removeLiquidity`** gained `hookData`. **`simulateSwapAndRevert`** gained `recipient` and `hookData` so off-chain quotes run the same hooks as live swaps.

Secondary breaks (also ABI-level): pool-creation immutables struct, factory read functions, events, and **metric-periphery** forwarding `hookData` on Swapper, LiquidityAdder, and DataProvider. This SDK release re-syncs its ABIs and encoders to the pinned contracts.

**If you integrate directly with contracts:** redeploy or upgrade to the pinned core/periphery commits; update every `swap`, `addLiquidity`, `removeLiquidity`, and quote/simulation call.

**If you use this SDK:** upgrade to `0.2.0` and audit all pool create, liquidity, swap, and quote code paths.

### Breaking — metric-core ABIs (`bc0fe2b`)

These on-chain changes drive the SDK break. Old selectors and argument lists are invalid against new deployments.

- **Pool creation immutables** — `depositAllowlistProvider`, `swapAllowlistProvider`, and `reportSwapToPriceProvider` removed; replaced by `hooks` (address) and `hooksPermissions` (uint16 bitmask).
- **`hookData` on pool actions** — `addLiquidity` and `swap` now take both `callbackData` (IERC20 callback payload) and `hookData` (forwarded to `IMetricOmmHooks`); `removeLiquidity` takes `hookData`; `simulateSwapAndRevert` takes `recipient` and `hookData`.
- **Pool immutables read path** — immutables live on the pool via `getImmutables()`; factory `poolImmutables`, `poolTokens`, `getTokens`, and `poolScaleMultipliers` removed.
- **Factory registry** — `poolByIdx` renamed to `idxToPool`; `poolToIdx` and `isPool` added; index 0 reserved (`nextPoolIdx` starts at 1).
- **Callback interfaces** — `metricOmmSwapCallback` and `metricOmmModifyLiquidityCallback` rename the bytes param from `data` to `callbackData`.
- **Deployer** — `MetricOmmPoolDeployer` links `LiquidityLib` (library dependency change for deploy scripts).
- **Behavioral fixes** (same ABI family, different runtime results on edge paths) — swap-math audit fixes; action-scoped reentrancy guard; `inSwap` view; swap hooks run in `simulateSwapAndRevert`.

### Breaking — metric-periphery ABIs (`64c336d`)

Periphery ABIs follow core hook forwarding. Pre-hooks Swapper/LiquidityAdder calldata is not compatible.

- **`hookData` on all periphery mutators** — `MetricOmmPoolLiquidityAdder` add-liquidity methods and `MetricOmmPoolSwapper` swap methods append `hookData`; `quoteSwap` uses an eight-argument overload with `recipient` and `hookData` (legacy six-argument overload remains but does not match hook-enabled execution).
- **Constructor changes** — `MetricOmmPoolSwapper(weth)` only (no `poolFactory`); `MetricOmmPoolLiquidityAdder()` has no args.
- **DataProvider** — `quoteSwap` aligned with hook-aware pool simulation.
- **Allowlist contracts removed** — standalone `DepositAllowlist` / `SwapAllowlist` replaced by hook subhooks in periphery (`DepositAllowlistHook`, `SwapAllowlistHook`, `SwapReporterHook`, etc.).

### Breaking — SDK (v1) — mirrors contract ABIs

Synced ABIs: `MetricOmmPool`, `MetricOmmPoolFactory`, `MetricOmmPoolSwapper`, `MetricOmmPoolLiquidityAdder`, `MetricOmmPoolDataProvider`.

- **`CreatePoolFactoryParams`** — `hooks` / `hooksPermissions` replace allowlist providers; `reportSwapToPriceProvider` removed.
- **`getPoolImmutables`** — reads `pool.getImmutables()` instead of `factory.poolImmutables(pool)`.
- **Liquidity encoders** — append `hookData` (default `0x`) on add and remove calldata.
- **Swap encoders and quotes** — append `hookData`; `quoteSwap` / slippage builders use eight-arg shape with `recipient` + `hookData`. Pass the same values at quote and execution when hooks are enabled.
- **`quoteExpectedAmountsForSwapExactInput` / `quoteExpectedAmountsForSwapExactOutput`** — now require `recipient`.

### Changed — SDK (v1)

- Bid/ask resolution reads `getImmutables` on the pool (`factoryAddress` no longer required when prices are omitted).
- Test harness deploys linked `LiquidityLib` for `MetricOmmPoolDeployer` and uses `MockWETH9` for swapper setup.

### Fixed — SDK (v1)

- Quote and slippage paths call the hook-aware `quoteSwap` overload so off-chain quotes match on-chain execution when `recipient` and `hookData` align.

### Not wrapped by this SDK yet

- **metric-periphery** `MetricOmmSimpleRouter` (single- and multi-hop exact-input/output swaps).

## [0.0.14] - 2026-03-31

### Changed

- Pool creation params now use explicit **scaled** naming for initial per-share token densities:
  - `initialToken0PerShare` -> `initialScaledToken0PerShareE18`
  - `initialToken1PerShare` -> `initialScaledToken1PerShareE18`
- `CreatePoolFactoryParams` docs and examples now clearly describe that initial per-share values are in internal scaled units (not native token decimals), with guidance for representing 1 token/share.
- `prepareFactoryCreatePoolParams` now maps the renamed scaled fields to factory calldata, and create-pool executable inputs/tests were updated to the new naming.

## [0.0.13] - 2026-03-30

### Added

- **HyperEVM support**: added `ChainId.HYPEREVM` (chain ID 999) and contract addresses (factory, poolDeployer, router, stateView, wrappedNative/WHYPE).
- **Monad support**: added `ChainId.MONAD` (chain ID 143) and contract addresses (factory, poolDeployer, router, stateView, wrappedNative/WMON).
- `Multicall3` ABI (`src/abis/Multicall3.ts`).

### Changed

- `exec/pool/collect-protocol-fees.ts` now batches fee collection across multiple pools into a single transaction using `Multicall3::aggregate`.

## [0.0.12] - 2026-03-20

### Added

- **Moved scripts** to interact with (pool|factory|router|erc20) to `exec/(pool|factory|router|erc20)/`.
- **New executables for collecting fees**:
  - `exec/pool/collect-protocol-fees.ts`
  - `exec/factory/collect.ts`
- New executables for inspecting pool state and quoting swaps:
  - `exec/pool/inspect-pool.ts` — detailed pool state view.
  - `exec/router/quote-swap.ts` — CLI swap quote tool.
- Factory fee collection SDK helpers:
  - `getFactoryAssetBalances` — reads factory balances for multiple assets (including native ETH via zero address).
  - `collectFactoryFees` — sequentially executes `collectTokens`/`collectETH` for non-zero assets.
- `quoteSwap` — low-level swap quote function exposed from `src/router/swap.ts`; returns `amount0Delta`, `amount1Delta`, `amountIn`, and `amountOut`.
- `QuoteSwapParams` and `QuoteSwapResult` types exported from the router module.

### Changed

- `getPoolState` now reads via `StateView` contract (`slot0` + `slot1` calls) instead of calling `getState` directly on the pool. **Breaking**: requires a `stateViewAddress` argument.
- Default `specAmountBufferPercent` changed from `1` to `0` across all liquidity builder functions (`buildModifyLiquidityArgsForAddition`, `buildModifyLiquidityArgsForUniformAddition`, `buildModifyLiquidityArgsForUniformAdditionWithTotalTokenAmount`, `buildModifyLiquidityArgsForRemoval`, `buildModifyLiquidityArgsForPercentageRemoval`).

## [0.0.11] - 2026-03-09

### Changed

- `specAmountBufferPercent` semantics were aligned with the name and are now treated as percent units (`1` = 1%, `0.01` = 0.01%).

### Fixed

- `scripts/actions/remove-liquidity.ts`: fixed percentage-to-shares conversion so entered percentages map correctly to removed shares.

## [0.0.6] - 2026-02-27

### Added

- Swap quote-only helpers: `quoteExpectedAmountsForSwapExactInput` and `quoteExpectedAmountsForSwapExactOutput`.
- Quote-only params types: `QuoteExpectedAmountsForSwapExactInputParams` and `QuoteExpectedAmountsForSwapExactOutputParams` (build params minus `recipient` and `deadline`).
- Optional `prices` input (`{ bidPriceX64, askPriceX64 }`) on swap build params to bypass on-chain price-provider read when values are already available.

### Changed

- Swap price-provider reads now use UI ABI endpoint (`PriceProviderUiAbi.getBidAndAskPriceUi`).
- Swap quote paths correctly read `simulateContract(...).result` tuple payload instead of array-destructuring the wrapper object.
- Exact-input `minAmountOut` slippage math fixed to divide by `BPS_BASE`.

## [0.0.5] - 2026-02-26

### Added

- Exported shared liquidity math helpers (`ONE_E18`, `ceilDiv`, `toPriceX18`, token conversion helpers, scaled delta conversion).
- Args-first liquidity builder APIs and related exported arg types.
- Args-first swap builders and arg types: `buildArgsForSwapExactInput`, `buildArgsForSwapExactOutput`, `SwapExactInputArgs`, and `SwapExactOutputArgs`.
- Swap quote-aware builders that return expected amounts together with args: `buildArgsAndExpectedAmountsForSwapExactInput` and `buildArgsAndExpectedAmountsForSwapExactOutput`.
- `PriceProviderAbi` and ABI sync support for `IPriceProvider`.

### Changed

- Liquidity flows were unified around `ModifyLiquidityArgs` builders (`buildModifyLiquidityArgsForAddition/UniformAddition/PercentageRemoval/Removal`) with flattened inputs.
- `encodeModifyLiquidityCalldata` now operates on direct `ModifyLiquidityArgs` tuple payloads.
- Swap arg builders now derive slippage-protected limits from on-chain `quoteSwap` using pool immutables and the pool price provider bid/ask.
- `prepareSwapExactInputCalldata` and `prepareSwapExactOutputCalldata` accept either params or prebuilt args tuples.
- Swap type naming was normalized: low-level tuple-matching structs use `*Params`; high-level builder inputs use `Build*Params`.

### Removed

- Legacy liquidity compatibility aliases and deprecated wrapper APIs.
- Legacy nested `params` adapter paths for liquidity arg builders.
- Legacy position compatibility module surface.
