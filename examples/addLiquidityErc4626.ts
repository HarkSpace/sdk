/**
 * Weighted liquidity add to a (WETH, ERC-4626 vault) pool funded with native ETH and the vault's
 * underlying asset. Approve `asset1` on `addresses.liquidityAdder` before sending.
 */
import type { Account, Address, Chain, Transport, WalletClient } from "viem";
import type { ChainAddresses, LiquidityCursorBounds, PoolLiquidityDelta } from "../src/index.js";
// #region docs
import { PAYER_BALANCE, prepareAddLiquidityWeightedCalldata } from "../src/index.js";
// #endregion docs

export async function addLiquidityNativeAndErc4626({
  walletClient,
  addresses,
  pool,
  salt,
  weightDeltas,
  bounds,
  ethAmount,
  vault1,
  asset1,
  asset1Amount,
}: {
  walletClient: WalletClient<Transport, Chain, Account>;
  addresses: ChainAddresses;
  pool: Address;
  salt: bigint;
  weightDeltas: PoolLiquidityDelta;
  bounds: LiquidityCursorBounds;
  ethAmount: bigint;
  vault1: Address;
  asset1: Address;
  asset1Amount: bigint;
}) {
  // #region docs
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
  // #endregion docs
  return { hash };
}
