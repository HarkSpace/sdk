import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  getAddress,
  keccak256,
  parseAbi,
  toBytes,
  type Hex,
} from "viem";
import * as abis from "../src/abis/index.js";
import * as sdk from "../src/index.js";

const CALLER = getAddress("0x00000000000000000000000000000000000000aa");
const ZAP_ADDR = getAddress("0x00000000000000000000000000000000000000bb");
const OTHER_ADDR = getAddress("0x00000000000000000000000000000000000000cc");

const SEQUENCE_EVENT_ABIS = parseAbi([
  "event SequenceStepFailed(address indexed caller, uint256 index, bytes4 selector, bytes reason)",
  "event SequenceStepFailed(address indexed caller, uint256 index, bytes4 reason)",
  "event Unrelated(uint256 value)",
]);

const EXTRA_TEST_ERRORS = parseAbi([
  "error FeedStalled()",
  "error FeedNotFound(bytes32 feedId)",
  "error InsufficientGas(uint256 available, uint256 required)",
  "error BinShareCapExceeded(int16 binIdx, uint256 totalShares, uint256 maxShares)",
  "error UnauthorizedCaller()",
  "error InvalidRouter()",
  "error AddressEmptyCode(address target)",
  "error FailedCall()",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "error ERC4626ExceededMaxDeposit(address receiver, uint256 assets, uint256 max)",
  "error Error(string)",
  "error Panic(uint256)",
  "error SequenceFailed(bytes[] results, uint8[] statuses)",
  "error CustomAggregatorError(uint256 code)",
]);

function make4ArgLog(reason: Hex, index = 0n, address = ZAP_ADDR, caller = CALLER) {
  const selector = (reason.length >= 10 ? reason.slice(0, 10) : "0x00000000") as Hex;
  const topics = encodeEventTopics({
    abi: SEQUENCE_EVENT_ABIS,
    eventName: "SequenceStepFailed",
    args: { caller },
  }) as readonly Hex[];
  const data = encodeAbiParameters(
    [{ type: "uint256" }, { type: "bytes4" }, { type: "bytes" }],
    [index, selector, reason],
  );
  return { address, data, topics };
}

function make3ArgLegacyLog(selector: Hex, index = 0n, address = ZAP_ADDR, caller = CALLER) {
  const abi3Arg = parseAbi([
    "event SequenceStepFailed(address indexed caller, uint256 index, bytes4 reason)",
  ]);
  const topics = encodeEventTopics({
    abi: abi3Arg,
    eventName: "SequenceStepFailed",
    args: { caller },
  }) as readonly Hex[];
  const data = encodeAbiParameters([{ type: "uint256" }, { type: "bytes4" }], [index, selector]);
  return { address, data, topics };
}

describe("OracleErrorsAbi & selector uniqueness", () => {
  it("contains concrete oracle errors and has zero selector collisions across all Metric ABIs", () => {
    const bySelector = new Map<string, string>();
    for (const [name, abi] of Object.entries(abis)) {
      for (const item of abi as readonly {
        type: string;
        name?: string;
        inputs?: readonly { type: string }[];
      }[]) {
        if (item.type !== "error" || !item.name) continue;
        const sig = `${item.name}(${(item.inputs ?? []).map((i) => i.type).join(",")})`;
        const sel = keccak256(toBytes(sig)).slice(0, 10);
        const prev = bySelector.get(sel);
        if (prev && prev !== sig) {
          assert.fail(`Selector collision ${sel} in ${name}: ${prev} vs ${sig}`);
        }
        bySelector.set(sel, sig);
      }
    }
    assert.ok(bySelector.has(keccak256(toBytes("FeedStalled()")).slice(0, 10)));
    assert.ok(bySelector.has(keccak256(toBytes("StaleConsent()")).slice(0, 10)));
    assert.ok(bySelector.has(keccak256(toBytes("FeedNotFound(bytes32)")).slice(0, 10)));
  });
});

describe("decodeMetricError", () => {
  it("flags empty 0x reverts and Errors.FailedCall as isEmptyRevert", () => {
    const empty = sdk.decodeMetricError("0x");
    assert.equal(empty.raw, "0x");
    assert.equal(empty.selector, null);
    assert.equal(empty.errorName, null);
    assert.equal(empty.args, undefined);
    assert.equal(empty.isEmptyRevert, true);
    assert.equal(empty.innerError, null);

    const short = sdk.decodeMetricError("0x1234");
    assert.equal(short.selector, null);
    assert.equal(short.errorName, null);
    assert.equal(short.isEmptyRevert, false);

    const failedCallData = encodeErrorResult({
      abi: EXTRA_TEST_ERRORS,
      errorName: "FailedCall",
    });
    const failedCall = sdk.decodeMetricError(failedCallData);
    assert.equal(failedCall.errorName, "FailedCall");
    assert.equal(failedCall.selector, "0xd6bda275");
    assert.equal(failedCall.isEmptyRevert, true);
    assert.equal(failedCall.innerError, null);
  });

  it("decodes standard Error(string) and Panic(uint256)", () => {
    const err = encodeErrorResult({
      abi: EXTRA_TEST_ERRORS,
      errorName: "Error",
      args: ["insufficient balance"],
    });
    const decodedErr = sdk.decodeMetricError(err);
    assert.equal(decodedErr.errorName, "Error");
    assert.deepEqual(decodedErr.args, ["insufficient balance"]);
    assert.equal(decodedErr.isEmptyRevert, false);

    const panic = encodeErrorResult({
      abi: EXTRA_TEST_ERRORS,
      errorName: "Panic",
      args: [0x11n],
    });
    const decodedPanic = sdk.decodeMetricError(panic);
    assert.equal(decodedPanic.errorName, "Panic");
    assert.deepEqual(decodedPanic.args, [0x11n]);
    assert.equal(decodedPanic.isEmptyRevert, false);
  });

  it("decodes Zap, Router, Pool, Extension, OZ, and concrete Oracle errors", () => {
    const insGas = sdk.decodeMetricError(
      encodeErrorResult({
        abi: EXTRA_TEST_ERRORS,
        errorName: "InsufficientGas",
        args: [120_000n, 500_000n],
      }),
    );
    assert.equal(insGas.errorName, "InsufficientGas");
    assert.deepEqual(insGas.args, [120_000n, 500_000n]);

    const cap = sdk.decodeMetricError(
      encodeErrorResult({
        abi: EXTRA_TEST_ERRORS,
        errorName: "BinShareCapExceeded",
        args: [-3, 1_500n, 1_000n],
      }),
    );
    assert.equal(cap.errorName, "BinShareCapExceeded");
    assert.deepEqual(cap.args, [-3, 1_500n, 1_000n]);

    const feedId = `0x${"ab".repeat(32)}` as Hex;
    const feedNotFound = sdk.decodeMetricError(
      encodeErrorResult({
        abi: EXTRA_TEST_ERRORS,
        errorName: "FeedNotFound",
        args: [feedId],
      }),
    );
    assert.equal(feedNotFound.errorName, "FeedNotFound");
    assert.deepEqual(feedNotFound.args, [feedId]);

    const allowance = sdk.decodeMetricError(
      encodeErrorResult({
        abi: EXTRA_TEST_ERRORS,
        errorName: "ERC20InsufficientAllowance",
        args: [ZAP_ADDR, 10n, 100n],
      }),
    );
    assert.equal(allowance.errorName, "ERC20InsufficientAllowance");

    const maxDeposit = sdk.decodeMetricError(
      encodeErrorResult({
        abi: EXTRA_TEST_ERRORS,
        errorName: "ERC4626ExceededMaxDeposit",
        args: [CALLER, 500n, 100n],
      }),
    );
    assert.equal(maxDeposit.errorName, "ERC4626ExceededMaxDeposit");
  });

  it("recursively unwraps PriceProviderFailed, WrappedError, and SequenceFailed", () => {
    const feedStalled = encodeErrorResult({ abi: EXTRA_TEST_ERRORS, errorName: "FeedStalled" });
    const ppFailed = encodeErrorResult({
      abi: abis.MetricOmmPoolAbi,
      errorName: "PriceProviderFailed",
      args: [feedStalled],
    });
    const wrapped = encodeErrorResult({
      abi: abis.MetricOmmSwapQuoterAbi,
      errorName: "WrappedError",
      args: [OTHER_ADDR, "0x12345678", ppFailed],
    });

    const decodedPp = sdk.decodeMetricError(ppFailed);
    assert.equal(decodedPp.errorName, "PriceProviderFailed");
    assert.equal(decodedPp.isEmptyRevert, false);
    assert.equal(decodedPp.innerError?.errorName, "FeedStalled");
    assert.equal(decodedPp.innerError?.isEmptyRevert, false);

    const decodedWrapped = sdk.decodeMetricError(wrapped);
    assert.equal(decodedWrapped.errorName, "WrappedError");
    assert.equal(decodedWrapped.innerError?.errorName, "PriceProviderFailed");
    assert.equal(decodedWrapped.innerError?.innerError?.errorName, "FeedStalled");

    const insDeposit = encodeErrorResult({
      abi: abis.MetricOmmPoolLiquidityZapAbi,
      errorName: "InsufficientDeposit",
      args: [10n, 20n, 50n, 20n],
    });
    const seqFailed = encodeErrorResult({
      abi: EXTRA_TEST_ERRORS,
      errorName: "SequenceFailed",
      args: [
        ["0x", ppFailed, insDeposit, "0x"],
        [
          sdk.StepStatus.SUCCESS,
          sdk.StepStatus.FAILURE,
          sdk.StepStatus.FAILURE,
          sdk.StepStatus.NOT_EXECUTED,
        ],
      ],
    });
    const decodedSeq = sdk.decodeMetricError(seqFailed);
    assert.equal(decodedSeq.errorName, "SequenceFailed");
    assert.equal(decodedSeq.sequenceSteps?.length, 4);
    assert.equal(decodedSeq.sequenceSteps?.[0]?.error, null);
    assert.equal(decodedSeq.sequenceSteps?.[1]?.error?.errorName, "PriceProviderFailed");
    assert.equal(decodedSeq.sequenceSteps?.[1]?.error?.innerError?.errorName, "FeedStalled");
    assert.equal(decodedSeq.sequenceSteps?.[2]?.error?.errorName, "InsufficientDeposit");
    assert.equal(decodedSeq.sequenceSteps?.[3]?.error, null);
    assert.equal(decodedSeq.innerError?.errorName, "InsufficientDeposit");
  });

  it("handles unknown custom errors and supports extraAbis", () => {
    const customData = encodeErrorResult({
      abi: EXTRA_TEST_ERRORS,
      errorName: "CustomAggregatorError",
      args: [99n],
    });
    const unknown = sdk.decodeMetricError(customData);
    assert.equal(unknown.errorName, null);
    assert.equal(unknown.isEmptyRevert, false);
    assert.equal(unknown.selector, customData.slice(0, 10).toLowerCase());

    const known = sdk.decodeMetricError(customData, { extraAbis: [EXTRA_TEST_ERRORS] });
    assert.equal(known.errorName, "CustomAggregatorError");
    assert.deepEqual(known.args, [99n]);
  });

  it("decodes ExternalSwapExecutor and OpenZeppelin AddressEmptyCode errors", () => {
    const unauth = sdk.decodeMetricError(
      encodeErrorResult({ abi: EXTRA_TEST_ERRORS, errorName: "UnauthorizedCaller" }),
    );
    assert.equal(unauth.errorName, "UnauthorizedCaller");

    const invalidRouter = sdk.decodeMetricError(
      encodeErrorResult({ abi: EXTRA_TEST_ERRORS, errorName: "InvalidRouter" }),
    );
    assert.equal(invalidRouter.errorName, "InvalidRouter");

    const emptyCode = sdk.decodeMetricError(
      encodeErrorResult({
        abi: EXTRA_TEST_ERRORS,
        errorName: "AddressEmptyCode",
        args: [OTHER_ADDR],
      }),
    );
    assert.equal(emptyCode.errorName, "AddressEmptyCode");
    assert.deepEqual(emptyCode.args, [OTHER_ADDR]);
  });
});

describe("parseSequenceStepFailedLogs", () => {
  it("parses 4-arg SequenceStepFailed logs with nested errors, empty reverts, and FailedCall", () => {
    const feedStalled = encodeErrorResult({ abi: EXTRA_TEST_ERRORS, errorName: "FeedStalled" });
    const ppFailed = encodeErrorResult({
      abi: abis.MetricOmmPoolAbi,
      errorName: "PriceProviderFailed",
      args: [feedStalled],
    });
    const insDeposit = encodeErrorResult({
      abi: abis.MetricOmmPoolLiquidityZapAbi,
      errorName: "InsufficientDeposit",
      args: [100n, 200n, 500n, 200n],
    });
    const failedCall = encodeErrorResult({ abi: EXTRA_TEST_ERRORS, errorName: "FailedCall" });
    const unrelatedLog = {
      address: ZAP_ADDR,
      topics: encodeEventTopics({
        abi: SEQUENCE_EVENT_ABIS,
        eventName: "Unrelated",
      }) as readonly Hex[],
      data: encodeAbiParameters([{ type: "uint256" }], [1n]),
    };

    const parsed = sdk.parseSequenceStepFailedLogs([
      unrelatedLog,
      make4ArgLog(ppFailed, 1n),
      make4ArgLog("0x", 2n),
      make4ArgLog(failedCall, 3n),
      make4ArgLog(insDeposit, 4n, OTHER_ADDR),
    ]);

    assert.equal(parsed.length, 4);

    assert.equal(parsed[0]!.stepIndex, 1);
    assert.equal(parsed[0]!.caller.toLowerCase(), CALLER.toLowerCase());
    assert.equal(parsed[0]!.decoded?.errorName, "PriceProviderFailed");
    assert.equal(parsed[0]!.innerError?.errorName, "FeedStalled");
    assert.equal(parsed[0]!.isEmptyRevert, false);
    assert.equal(parsed[0]!.isLegacy, false);

    assert.equal(parsed[1]!.stepIndex, 2);
    assert.equal(parsed[1]!.selector, "0x00000000");
    assert.equal(parsed[1]!.rawReason, "0x");
    assert.equal(parsed[1]!.decoded, null);
    assert.equal(parsed[1]!.innerError, null);
    assert.equal(parsed[1]!.isEmptyRevert, true);

    assert.equal(parsed[2]!.stepIndex, 3);
    assert.equal(parsed[2]!.decoded?.errorName, "FailedCall");
    assert.equal(parsed[2]!.isEmptyRevert, true);

    assert.equal(parsed[3]!.stepIndex, 4);
    assert.equal(parsed[3]!.decoded?.errorName, "InsufficientDeposit");

    const filtered = sdk.parseSequenceStepFailedLogs(
      [make4ArgLog(ppFailed, 1n, ZAP_ADDR), make4ArgLog(insDeposit, 4n, OTHER_ADDR)],
      { address: ZAP_ADDR },
    );
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]!.stepIndex, 1);
  });

  it("supports legacy 3-arg SequenceStepFailed logs during rollout and can opt out", () => {
    const ppSelector = encodeErrorResult({
      abi: abis.MetricOmmPoolAbi,
      errorName: "PriceProviderFailed",
      args: ["0x"],
    }).slice(0, 10) as Hex;

    const logs = [
      make3ArgLegacyLog(ppSelector, 0n),
      make3ArgLegacyLog("0x00000000", 1n),
      make3ArgLegacyLog("0xd6bda275", 2n),
    ];

    const parsed = sdk.parseSequenceStepFailedLogs(logs);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0]!.isLegacy, true);
    assert.equal(parsed[0]!.selector, ppSelector.toLowerCase());
    assert.equal(parsed[0]!.errorName, "PriceProviderFailed");
    assert.equal(parsed[0]!.decoded, null);
    assert.equal(parsed[0]!.isEmptyRevert, false);

    assert.equal(parsed[1]!.isLegacy, true);
    assert.equal(parsed[1]!.rawReason, "0x");
    assert.equal(parsed[1]!.isEmptyRevert, true);
    assert.equal(parsed[1]!.errorName, null);

    assert.equal(parsed[2]!.isLegacy, true);
    assert.equal(parsed[2]!.isEmptyRevert, true);
    assert.equal(parsed[2]!.errorName, "FailedCall");

    assert.equal(sdk.parseSequenceStepFailedLogs(logs, { includeLegacy: false }).length, 0);
  });

  it("recovers errorName from selector when 4-arg reason payload is truncated at 4096 bytes", () => {
    const truncatedReason = `0x${encodeErrorResult({
      abi: abis.MetricOmmPoolAbi,
      errorName: "PriceProviderFailed",
      args: ["0x"],
    })
      .slice(2, 10)
      .padEnd(4096 * 2, "aa")}` as Hex;

    const topics = encodeEventTopics({
      abi: SEQUENCE_EVENT_ABIS,
      eventName: "SequenceStepFailed",
      args: { caller: CALLER },
    }) as readonly Hex[];
    const data = encodeAbiParameters(
      [{ type: "uint256" }, { type: "bytes4" }, { type: "bytes" }],
      [0n, truncatedReason.slice(0, 10) as Hex, truncatedReason],
    );

    const parsed = sdk.parseSequenceStepFailedLogs([{ address: ZAP_ADDR, topics, data }]);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.decoded, null);
    assert.equal(parsed[0]!.errorName, "PriceProviderFailed");
    assert.equal(parsed[0]!.selector, truncatedReason.slice(0, 10).toLowerCase());
    assert.equal(parsed[0]!.isLegacy, false);
  });
});
