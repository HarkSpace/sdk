import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getAddress, type Address, type PublicClient } from "viem";
import { resolveSwapPath, resolveZeroForOne } from "../src/swap/path.js";

const tokenA = "0x0000000000000000000000000000000000000001";
const tokenB = "0x0000000000000000000000000000000000000002";
const tokenC = "0x0000000000000000000000000000000000000003";
const poolAB = "0x00000000000000000000000000000000000000aa";
const poolBC = "0x00000000000000000000000000000000000000bb";

const POOLS: Record<string, { token0: Address; token1: Address }> = {
  [poolAB]: { token0: tokenA, token1: tokenB },
  [poolBC]: { token0: tokenB, token1: tokenC },
};

/** A client that answers `getImmutables` and counts reads per pool. */
function countingClient(options: { failFirst?: boolean } = {}) {
  const reads: string[] = [];
  let failNext = options.failFirst ?? false;
  const client = {
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
      assert.equal(functionName, "getImmutables");
      reads.push(address.toLowerCase());
      if (failNext) {
        failNext = false;
        throw new Error("transient RPC failure");
      }
      const imm = POOLS[address.toLowerCase()];
      if (!imm) throw new Error(`unknown pool: ${address}`);
      return imm;
    },
  } as unknown as PublicClient;
  return { client, reads };
}

describe("pool token cache", () => {
  it("reads each pool once per client across repeated path resolutions", async () => {
    const { client, reads } = countingClient();

    for (let i = 0; i < 5; i++) {
      const path = await resolveSwapPath(client, tokenA, tokenC, [poolAB, poolBC]);
      assert.deepEqual(path.zeroForOnes, [true, true]);
      assert.deepEqual(
        path.tokens,
        [tokenA, tokenB, tokenC].map((token) => getAddress(token)),
      );
    }
    assert.equal(await resolveZeroForOne(client, poolBC, tokenC, tokenB), false);

    assert.deepEqual(reads, [poolAB, poolBC]);
  });

  it("shares one in-flight read between concurrent callers", async () => {
    const { client, reads } = countingClient();

    const results = await Promise.all(
      Array.from({ length: 4 }, () => resolveZeroForOne(client, poolAB, tokenB, tokenA)),
    );

    assert.deepEqual(results, [false, false, false, false]);
    assert.deepEqual(reads, [poolAB]);
  });

  it("treats checksummed and lowercase pool addresses as the same pool", async () => {
    const { client, reads } = countingClient();

    await resolveZeroForOne(client, poolAB, tokenA, tokenB);
    await resolveZeroForOne(client, getAddress(poolAB), tokenA, tokenB);

    assert.deepEqual(reads, [poolAB]);
  });

  it("does not remember a failed read", async () => {
    const { client, reads } = countingClient({ failFirst: true });

    await assert.rejects(
      resolveZeroForOne(client, poolAB, tokenA, tokenB),
      /transient RPC failure/,
    );
    assert.equal(await resolveZeroForOne(client, poolAB, tokenA, tokenB), true);
    assert.equal(await resolveZeroForOne(client, poolAB, tokenA, tokenB), true);

    assert.deepEqual(reads, [poolAB, poolAB]);
  });

  it("keeps a separate cache per client", async () => {
    const first = countingClient();
    const second = countingClient();

    await resolveZeroForOne(first.client, poolAB, tokenA, tokenB);
    await resolveZeroForOne(second.client, poolAB, tokenA, tokenB);

    assert.deepEqual(first.reads, [poolAB]);
    assert.deepEqual(second.reads, [poolAB]);
  });

  it("still rejects a token that is not in the pool, from cached tokens", async () => {
    const { client, reads } = countingClient();

    await resolveZeroForOne(client, poolAB, tokenA, tokenB);
    await assert.rejects(
      resolveZeroForOne(client, poolAB, tokenC, tokenB),
      /is not a token in pool/,
    );

    assert.deepEqual(reads, [poolAB]);
  });
});
