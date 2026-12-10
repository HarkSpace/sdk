/**
 * Single-sided (or arbitrary-ratio) zap into a weighted bin shape via MetricOmmPoolLiquidityZap,
 * plus an ERC-4626 underlying settlement variant using `prepareZapInCalldata`.
 */
import type { Account, Address, Chain, PublicClient, Transport, WalletClient } from "viem";
// #region docs
import { erc20Abi } from "viem";
import {
  buildZapInParams,
  encodeZapInCalldata,
  estimateZapSwap,
  simulateZapIn,
  type ChainAddresses,
} from "../src/index.js";
// #endregion docs
// #region docs:erc4626
import { PAYER_BALANCE, prepareZapInCalldata, type ZapInParams } from "../src/index.js";
// #endregion docs:erc4626

export async function zapLiquidity({
  publicClient,
  walletClient,
  addresses,
  liquidityZap,
  pool,
  token0,
  amount0In,
  bins,
  weights,
  deadline,
  salt = 0n,
}: {
  publicClient: PublicClient;
  walletClient: WalletClient<Transport, Chain, Account>;
  addresses: ChainAddresses;
  liquidityZap: Address;
  pool: Address;
  token0: Address;
  amount0In: bigint;
  bins: readonly number[];
  weights?: readonly number[];
  deadline: bigint;
  salt?: bigint;
}) {
  // #region docs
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
  // #endregion docs
  return { hash, estimate, preview, salt: params.salt };
}

export async function zapLiquidityErc4626({
  walletClient,
  liquidityZap,
  params,
  vault0,
  asset0,
  asset0Amount,
  token1,
}: {
  walletClient: WalletClient<Transport, Chain, Account>;
  liquidityZap: Address;
  params: ZapInParams;
  vault0: Address;
  asset0: Address;
  asset0Amount: bigint;
  token1: Address;
}) {
  // #region docs:erc4626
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
  // #endregion docs:erc4626
  return { hash };
}
