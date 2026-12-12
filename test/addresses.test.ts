import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ADDRESSES,
  ChainId,
  getAddresses,
  getAddressesOrThrow,
  getImmutableAppPoolHelperForFactory,
  getSupportedChainIds,
  isChainDeployed,
  isChainSupported,
} from "../src/addresses.js";
import * as abis from "../src/abis/index.js";
import * as sdk from "../src/index.js";

describe("v1 addresses", () => {
  it("bundles the twelve deployed chains", () => {
    assert.deepEqual(getSupportedChainIds(), [
      ChainId.ETHEREUM,
      ChainId.BASE,
      ChainId.ARBITRUM,
      ChainId.AVALANCHE,
      ChainId.BNB,
      ChainId.POLYGON,
      ChainId.MEGAETH,
      ChainId.HYPEREVM,
      ChainId.MONAD,
      ChainId.ROBINHOOD,
      ChainId.ELYSIUM,
      ChainId.XLAYER,
    ]);
    for (const chainId of Object.values(ChainId)) {
      assert.equal(isChainSupported(chainId), true);
      assert.ok(getAddresses(chainId));
    }
  });

  it("deployed chains share protocol addresses", () => {
    const eth = ADDRESSES[ChainId.ETHEREUM];
    for (const chainId of getSupportedChainIds()) {
      const addresses = ADDRESSES[chainId];
      assert.equal(addresses.factory, eth.factory);
      assert.equal(addresses.poolDeployer, eth.poolDeployer);
      assert.equal(addresses.liquidityAdder, eth.liquidityAdder);
      assert.equal(addresses.liquidityZap, eth.liquidityZap);
      assert.equal(addresses.dataProvider, eth.dataProvider);
      assert.equal(addresses.simpleRouter, eth.simpleRouter);
      assert.equal(addresses.externalSwapExecutor, eth.externalSwapExecutor);
      assert.equal(addresses.quoter, eth.quoter);
      assert.deepEqual(addresses.extensions, eth.extensions);
    }

    assert.deepEqual(
      {
        factory: eth.factory,
        poolDeployer: eth.poolDeployer,
        liquidityAdder: eth.liquidityAdder,
        liquidityZap: eth.liquidityZap,
        dataProvider: eth.dataProvider,
        simpleRouter: eth.simpleRouter,
        externalSwapExecutor: eth.externalSwapExecutor,
        quoter: eth.quoter,
        extensions: eth.extensions,
      },
      {
        factory: "0x2a53833cc95548cf52c7b159110e22D3a9018f32",
        poolDeployer: "0x2E0A99A2E352043d1CA489cF45bf7B511BCcC738",
        liquidityAdder: "0x768587F812460B85adD52Ec6974Ca942E1fEF945",
        liquidityZap: "0xAAA7a405C7b357970361995C1061634e4df8E569",
        dataProvider: "0x9831026ce8D3C797D629A34D3200195194861116",
        simpleRouter: "0xfbE0C77E5Ac02bAd241fd430307478Eb91A8A92B",
        externalSwapExecutor: "0xBD083a5F73E4762a3F08C101661fFD236dE31227",
        quoter: "0x3A2fAa92eeC77A0Cc435760A710D7cE13F000D7c",
        extensions: {
          depositAllowlistExtension: "0x65FBa4Ee8f50772aB384f19e5520DdA420B1B47D",
          swapAllowlistExtension: "0x4Ca8d78873f0a66445CC05f9A1E705f1a58A6582",
          oracleValueStopLossExtension: "0xE4038fA09f0bB9963068afaF97BE0c045155090D",
          priceVelocityGuardExtension: "0xEbc53e61078976118E384f110c262A263decB84B",
          binShareCapExtension: "0x84fb7d80bD71766033D7a3BE5bDA6795E12800E9",
        },
      },
    );
  });

  it("chains with APP contracts use the current pair and key the previous one as legacy version 1", () => {
    for (const chainId of getSupportedChainIds().filter((id) => id !== ChainId.ELYSIUM)) {
      const addresses = ADDRESSES[chainId];
      assert.equal(addresses.immutableAppPoolHelper, "0xe546fFb5D6F50A5a2Cc4AF8820110405384eaB37");
      assert.equal(addresses.anchoredProviderFactory, "0x68c719EfA61e067330cCBBA648BD1310E79e4399");
      assert.deepEqual(addresses.legacyAppVersions, {
        1: {
          immutableAppPoolHelper: "0xD993832465F58306EDa8F35D2d10A2B4bCF0C7FB",
          anchoredProviderFactory: "0xb0eAE19259500Ac4Ca59b9a5cb8cDB2Da8076F0A",
        },
      });
    }
  });

  it("Elysium has no usable APP contracts", () => {
    const elysium = ADDRESSES[ChainId.ELYSIUM];
    assert.equal(elysium.immutableAppPoolHelper, null);
    assert.equal(elysium.anchoredProviderFactory, null);
    assert.deepEqual(elysium.legacyAppVersions, {});
    assert.equal(elysium.wrappedNative, "0xbA876237B0F021A6c6D852d6c26E107997cC5E81");
  });

  it("getImmutableAppPoolHelperForFactory finds the helper of the current and legacy factories", () => {
    assert.equal(
      getImmutableAppPoolHelperForFactory(
        ChainId.BASE,
        "0x68c719efa61e067330ccbba648bd1310e79e4399",
      ),
      "0xe546fFb5D6F50A5a2Cc4AF8820110405384eaB37",
    );
    assert.equal(
      getImmutableAppPoolHelperForFactory(
        ChainId.BASE,
        "0xa18ac3d0E2622C9d53C08967DE04bDb232480f22",
      ),
      undefined,
    );
    assert.equal(
      getImmutableAppPoolHelperForFactory(
        ChainId.BASE,
        "0xb0eAE19259500Ac4Ca59b9a5cb8cDB2Da8076F0A",
      ),
      "0xD993832465F58306EDa8F35D2d10A2B4bCF0C7FB",
    );
    assert.equal(
      getImmutableAppPoolHelperForFactory(
        ChainId.ELYSIUM,
        "0x68c719EfA61e067330cCBBA648BD1310E79e4399",
      ),
      undefined,
    );
    assert.equal(
      getImmutableAppPoolHelperForFactory(
        ChainId.BASE,
        "0x0000000000000000000000000000000000000001",
      ),
      undefined,
    );
    assert.equal(
      getImmutableAppPoolHelperForFactory(1234, "0x68c719EfA61e067330cCBBA648BD1310E79e4399"),
      undefined,
    );
  });

  it("X Layer uses WOKB", () => {
    assert.equal(
      ADDRESSES[ChainId.XLAYER].wrappedNative,
      "0xe538905cf8410324e03A5A23C1c177a474D59b2b",
    );
  });

  it("getAddressesOrThrow returns bundled deployment for configured chains", () => {
    for (const chainId of getSupportedChainIds()) {
      const addresses = getAddressesOrThrow(chainId);
      assert.equal(addresses.factory, ADDRESSES[chainId].factory);
      assert.equal(addresses.dataProvider, ADDRESSES[chainId].dataProvider);
      assert.equal(addresses.simpleRouter, ADDRESSES[chainId].simpleRouter);
      assert.equal(addresses.externalSwapExecutor, ADDRESSES[chainId].externalSwapExecutor);
      assert.equal(isChainDeployed(chainId), true);
    }
  });

  it("getAddressesOrThrow rejects unsupported chains", () => {
    assert.throws(() => getAddressesOrThrow(10), /Chain 10 has no v1 deployment in this SDK/);
  });

  it("exports the BinShareCapExtension ABI like the other bundled extensions", () => {
    assert.equal(sdk.BinShareCapExtensionAbi, abis.BinShareCapExtensionAbi);
    const functions = abis.BinShareCapExtensionAbi.filter((item) => item.type === "function").map(
      (item) => item.name,
    );
    assert.ok(functions.includes("defaultMaxBinShares"));
    assert.ok(functions.includes("beforeAddLiquidity"));
  });
});
