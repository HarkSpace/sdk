/**
 * Ethereum mainnet fork E2E tests with real NVDAx / wNVDAx (ERC-4626 xStock wrapper) and USDC.
 * Skipped unless ETHEREUM_RPC_URL is set.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { erc20Abi, isAddressEqual, maxUint256, parseEther, parseUnits, type Address } from "viem";
import * as sdk from "../src/index.js";
import { deployLinkedPoolDeployer, testBidAskPriceQ64 } from "./shared/testEnv.js";
import { getPoolAddressFromCreateReceipt } from "./shared/getPoolAddressFromCreateReceipt.js";

const NVDAX: Address = "0xc845b2894dBddd03858fd2D643B4eF725fE0849d";
const WNVDAX: Address = "0x93E62845C1DD5822EbC807ab71A5Fb750DecD15A";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const NVDAX_HOLDER: Address = "0x2d95F48Dcd958B39BE94cd8843AA1c9E30B78d1a";
const USDC_HOLDER: Address = "0x37305B1cD40574E4C5Ce33f8e8306Be057fD7341";
const XSTOCK_ROUNDING = 2n;

const ERC4626_ABI = [
  ...erc20Abi,
  {
    type: "function",
    name: "asset",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ name: "shares", type: "uint256" }],
  },
] as const;

describe("NVDAx / wNVDAx Ethereum fork E2E", { skip: !process.env.ETHEREUM_RPC_URL }, () => {
  it("swaps NVDAx <-> USDC and zaps single-sided NVDAx into a (wNVDAx, USDC) pool", async () => {
    const { viem, networkHelpers } = await network.connect({ network: "ethereumFork" });
    const publicClient = await viem.getPublicClient();
    const [deployer, user] = await viem.getWalletClients();

    const underlying = await publicClient.readContract({
      address: WNVDAX,
      abi: ERC4626_ABI,
      functionName: "asset",
    });
    assert.equal(isAddressEqual(underlying, NVDAX), true);

    // Deploy fresh protocol + zapper against real mainnet NVDAx, wNVDAx, and USDC.
    const factory = await viem.deployContract("MetricOmmPoolFactory", [
      deployer.account.address,
      deployer.account.address,
      0,
      0,
      65_535,
    ]);
    const poolDeployer = await deployLinkedPoolDeployer(viem, factory.address);
    await factory.write.setPoolDeployer([poolDeployer.address]);
    const dataProvider = await viem.deployContract("MetricOmmPoolDataProvider", [factory.address]);
    const liquidityAdder = await viem.deployContract("MetricOmmPoolLiquidityAdder", [
      factory.address,
      WETH,
    ]);
    const simpleRouter = await viem.deployContract("MetricOmmSimpleRouter", [
      WETH,
      factory.address,
    ]);
    const zap = await viem.deployContract("MetricOmmPoolLiquidityZapHarness", [
      factory.address,
      WETH,
    ]);

    const [token0, token1] =
      WNVDAX.toLowerCase() < USDC.toLowerCase() ? [WNVDAX, USDC] : [USDC, WNVDAX];
    const wNvdaxIsToken0 = isAddressEqual(token0, WNVDAX);

    const oracle = await viem.deployContract("MockOracle", []);
    await oracle.write.setTokens([token0, token1]);
    await oracle.write.setBidAndAskPrice([...testBidAskPriceQ64(wNvdaxIsToken0 ? 150 : 1 / 150)]);

    const createHash = await deployer.sendTransaction({
      to: factory.address,
      data: sdk.encodeCreatePoolCalldata({
        token0,
        token1,
        priceProvider: oracle.address,
        admin: deployer.account.address,
        adminFeeDestination: deployer.account.address,
        adminSpreadFeeE6: 3_000,
        adminNotionalFeeE8: 0,
        protocolSpreadFeeE6: 0,
        protocolNotionalFeeE8: 0,
        bidAskRefAsymmetryX8: 65_535,
        curBinDistFromProvidedPricePercent: 0,
        initialScaledAmount0PerE18Shares: parseUnits("1000", 18),
        initialScaledAmount1PerE18Shares: parseUnits("1000", 18),
        minimalOperationalLiquidity: 1_000n,
        nonNegativeBins: sdk.createUniformBins(10, 10_000),
        negativeBins: sdk.createUniformBins(10, 10_000),
      }),
    });
    const createReceipt = await publicClient.waitForTransactionReceipt({ hash: createHash });
    const pool = getPoolAddressFromCreateReceipt(createReceipt.logs);

    // Fund deployer and user from mainnet whales.
    await networkHelpers.setBalance(NVDAX_HOLDER, parseEther("10"));
    await networkHelpers.setBalance(USDC_HOLDER, parseEther("10"));
    await networkHelpers.impersonateAccount(NVDAX_HOLDER);
    await networkHelpers.impersonateAccount(USDC_HOLDER);
    const nvdaxWhale = await viem.getWalletClient(NVDAX_HOLDER);
    const usdcWhale = await viem.getWalletClient(USDC_HOLDER);

    await nvdaxWhale.writeContract({
      address: NVDAX,
      abi: erc20Abi,
      functionName: "transfer",
      args: [deployer.account.address, parseUnits("10", 18)],
    });
    await nvdaxWhale.writeContract({
      address: NVDAX,
      abi: erc20Abi,
      functionName: "transfer",
      args: [user.account.address, parseUnits("2", 18)],
    });
    await usdcWhale.writeContract({
      address: USDC,
      abi: erc20Abi,
      functionName: "transfer",
      args: [deployer.account.address, parseUnits("50000", 6)],
    });
    await usdcWhale.writeContract({
      address: USDC,
      abi: erc20Abi,
      functionName: "transfer",
      args: [user.account.address, parseUnits("500", 6)],
    });

    // Wrap deployer's NVDAx -> wNVDAx and seed pool liquidity.
    const deployerNvdax = await publicClient.readContract({
      address: NVDAX,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [deployer.account.address],
    });
    await deployer.writeContract({
      address: NVDAX,
      abi: erc20Abi,
      functionName: "approve",
      args: [WNVDAX, maxUint256],
    });
    await deployer.writeContract({
      address: WNVDAX,
      abi: ERC4626_ABI,
      functionName: "deposit",
      args: [deployerNvdax, deployer.account.address],
    });
    await deployer.writeContract({
      address: WNVDAX,
      abi: erc20Abi,
      functionName: "approve",
      args: [liquidityAdder.address, maxUint256],
    });
    await deployer.writeContract({
      address: USDC,
      abi: erc20Abi,
      functionName: "approve",
      args: [liquidityAdder.address, maxUint256],
    });

    const seedHash = await deployer.sendTransaction({
      to: liquidityAdder.address,
      data: sdk.encodeAddLiquidityExactSharesSelfCalldata({
        pool,
        salt: 0n,
        deltas: {
          binIdxs: [-3n, -2n, -1n, 0n, 1n, 2n, 3n],
          shares: Array(7).fill(parseUnits("0.001", 18)),
        },
        maxAmountToken0: sdk.MAX_UINT128,
        maxAmountToken1: sdk.MAX_UINT128,
        ...sdk.UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS,
      }),
    });
    await publicClient.waitForTransactionReceipt({ hash: seedHash });

    const block = await publicClient.getBlock();
    const deadline = block.timestamp + 3_600n;

    // 1. Swap NVDAx -> USDC via prepareExactInputSingleSwapCalldata
    const sellAmount = parseUnits("0.5", 18);
    await user.writeContract({
      address: NVDAX,
      abi: erc20Abi,
      functionName: "approve",
      args: [simpleRouter.address, maxUint256],
    });
    const usdcBefore = await publicClient.readContract({
      address: USDC,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [user.account.address],
    });
    const swapHash = await user.sendTransaction({
      to: simpleRouter.address,
      data: sdk.prepareExactInputSingleSwapCalldata({
        params: {
          pool,
          tokenIn: WNVDAX,
          tokenOut: USDC,
          zeroForOne: wNvdaxIsToken0,
          amountIn: 0n,
          amountOutMinimum: 1n,
          recipient: user.account.address,
          deadline,
          priceLimitX64: wNvdaxIsToken0 ? 0n : sdk.MAX_UINT128,
        },
        simpleRouter: simpleRouter.address,
        input: { kind: "erc4626Asset", asset: NVDAX, amount: sellAmount },
      }),
    });
    await publicClient.waitForTransactionReceipt({ hash: swapHash });

    const usdcAfter = await publicClient.readContract({
      address: USDC,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [user.account.address],
    });
    assert.ok(usdcAfter > usdcBefore);
    const routerNvdax = await publicClient.readContract({
      address: NVDAX,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [simpleRouter.address],
    });
    assert.ok(routerNvdax <= XSTOCK_ROUNDING);

    // 2. Single-sided NVDAx zap into (wNVDAx, USDC) via prepareZapInCalldata
    const zapAmount = parseUnits("0.5", 18);
    await user.writeContract({
      address: NVDAX,
      abi: erc20Abi,
      functionName: "approve",
      args: [zap.address, maxUint256],
    });
    const zapParams = await sdk.buildZapInParams({
      publicClient,
      pool,
      owner: user.account.address,
      bins: [-2, -1, 0, 1, 2],
      amount0In: wNvdaxIsToken0 ? sdk.PAYER_BALANCE : 0n,
      amount1In: wNvdaxIsToken0 ? 0n : sdk.PAYER_BALANCE,
      maxOracleDistanceChangePercent: 5,
      maxDeviationE6: 10_000,
      deadline,
      salt: 1n,
      factoryAddress: factory.address,
      dataProviderAddress: dataProvider.address,
    });

    const vaultLeg: sdk.LiquidityLegSettlement = {
      kind: "erc4626Asset",
      vault: WNVDAX,
      asset: NVDAX,
      amount: zapAmount,
    };
    const usdcLeg: sdk.LiquidityLegSettlement = { kind: "direct", token: USDC };

    const zapHash = await user.sendTransaction({
      to: zap.address,
      data: sdk.prepareZapInCalldata({
        params: zapParams,
        liquidityZap: zap.address,
        refundRecipient: user.account.address,
        token0: wNvdaxIsToken0 ? vaultLeg : usdcLeg,
        token1: wNvdaxIsToken0 ? usdcLeg : vaultLeg,
      }),
    });
    await publicClient.waitForTransactionReceipt({ hash: zapHash });

    const shares = await sdk.getPositionSharesForBins(
      publicClient,
      dataProvider.address,
      pool,
      user.account.address,
      1n,
      [-2, -1, 0, 1, 2],
    );
    assert.ok(shares.every((s) => s.shares > 0n));
    const zapNvdax = await publicClient.readContract({
      address: NVDAX,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [zap.address],
    });
    assert.ok(zapNvdax <= XSTOCK_ROUNDING);
  });
});
