/**
 * MetricAMM SDK Constants (v1)
 */

import type { Abi } from "viem";
import { MetricOmmPoolAbi } from "./abis/MetricOmmPool.js";
import { MetricOmmPoolDataProviderAbi } from "./abis/MetricOmmPoolDataProvider.js";
import { MetricOmmSimpleRouterAbi } from "./abis/MetricOmmSimpleRouter.js";
import { MetricOmmPoolLiquidityAdderAbi } from "./abis/MetricOmmPoolLiquidityAdder.js";
import { MetricOmmPoolLiquidityZapAbi } from "./abis/MetricOmmPoolLiquidityZap.js";
import { MetricOmmPoolFactoryAbi } from "./abis/MetricOmmPoolFactory.js";
import { MetricOmmSwapQuoterAbi } from "./abis/MetricOmmSwapQuoter.js";
import { OracleProviderAbi } from "./abis/OracleProvider.js";
import { ImmutableAppPoolHelperAbi } from "./abis/ImmutableAppPoolHelper.js";

// ============ Numeric Constants ============

/** Q64 format multiplier (2^64) */
export const Q64 = 2n ** 64n;

/** Max uint128 value for no price limit */
export const MAX_UINT128 = 2n ** 128n - 1n;

/**
 * Sentinel amount (`type(uint128).max`) for `...ThisPayer` router and liquidity-adder entry points,
 * instructing the contract to use its entire balance of the token.
 */
export const PAYER_BALANCE = MAX_UINT128;

/** Max int128 value for no slippage limit */
export const MAX_INT128 = 2n ** 127n - 1n;

/** Max position in bin */
export const MAX_UINT104 = 2n ** 104n - 1n;

/** Max int104 value */
export const MAX_INT104 = 2n ** 103n - 1n;

// ============ Internal ABI References ============

export const POOL_ABI = MetricOmmPoolAbi as Abi;
/** MetricOmmPoolDataProvider (pool reads + depth/quote views). */
export const DATA_PROVIDER_ABI = MetricOmmPoolDataProviderAbi as Abi;
export const SIMPLE_ROUTER_ABI = MetricOmmSimpleRouterAbi as Abi;
export const QUOTER_ABI = MetricOmmSwapQuoterAbi as Abi;
export const LIQUIDITY_ADDER_ABI = MetricOmmPoolLiquidityAdderAbi as Abi;
export const LIQUIDITY_ZAP_ABI = MetricOmmPoolLiquidityZapAbi as Abi;
export const POOL_FACTORY_ABI = MetricOmmPoolFactoryAbi as Abi;
export const IMMUTABLE_APP_POOL_HELPER_ABI = ImmutableAppPoolHelperAbi as Abi;
/** Abuse-protected providers oracle (pool registration + blacklist). */
export const ORACLE_PROVIDER_ABI = OracleProviderAbi as Abi;
