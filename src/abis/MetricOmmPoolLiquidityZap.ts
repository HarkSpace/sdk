export const MetricOmmPoolLiquidityZapAbi = [
  {
    inputs: [
      {
        internalType: "address",
        name: "factory",
        type: "address",
      },
      {
        internalType: "address",
        name: "weth",
        type: "address",
      },
    ],
    stateMutability: "nonpayable",
    type: "constructor",
  },
  {
    inputs: [],
    name: "AmountTooLarge",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "int16",
        name: "curBinIdx",
        type: "int16",
      },
      {
        internalType: "uint104",
        name: "curPosInBin",
        type: "uint104",
      },
      {
        internalType: "int16",
        name: "minimalCurBin",
        type: "int16",
      },
      {
        internalType: "uint104",
        name: "minimalPosition",
        type: "uint104",
      },
      {
        internalType: "int16",
        name: "maximalCurBin",
        type: "int16",
      },
      {
        internalType: "uint104",
        name: "maximalPosition",
        type: "uint104",
      },
    ],
    name: "BinPositionOutOfBounds",
    type: "error",
  },
  {
    inputs: [],
    name: "BinsNotSorted",
    type: "error",
  },
  {
    inputs: [],
    name: "CallbackContextNotActive",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "deadline",
        type: "uint256",
      },
    ],
    name: "DeadlineExpired",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "deviationE6",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "maxDeviationE6",
        type: "uint256",
      },
    ],
    name: "DeviationTooLarge",
    type: "error",
  },
  {
    inputs: [],
    name: "ETHTransferFailed",
    type: "error",
  },
  {
    inputs: [],
    name: "EmptyLiquidityDelta",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "amount0Deposited",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "amount1Deposited",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "minAmount0",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "minAmount1",
        type: "uint256",
      },
    ],
    name: "InsufficientDeposit",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "available",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "required",
        type: "uint256",
      },
    ],
    name: "InsufficientGas",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "token",
        type: "address",
      },
      {
        internalType: "uint256",
        name: "required",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "available",
        type: "uint256",
      },
    ],
    name: "InsufficientToken",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "required",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "available",
        type: "uint256",
      },
    ],
    name: "InsufficientWETH",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "int256",
        name: "binIdx",
        type: "int256",
      },
    ],
    name: "InvalidBinIndex",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "caller",
        type: "address",
      },
      {
        internalType: "address",
        name: "expectedPool",
        type: "address",
      },
    ],
    name: "InvalidCallbackCaller",
    type: "error",
  },
  {
    inputs: [],
    name: "InvalidFactory",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "pool",
        type: "address",
      },
    ],
    name: "InvalidPool",
    type: "error",
  },
  {
    inputs: [],
    name: "InvalidPositionOwner",
    type: "error",
  },
  {
    inputs: [],
    name: "InvalidRefundRecipient",
    type: "error",
  },
  {
    inputs: [],
    name: "InvalidWETH",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "leftover0",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "leftover1",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "bound0",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "bound1",
        type: "uint256",
      },
    ],
    name: "LeftoverAboveDustBound",
    type: "error",
  },
  {
    inputs: [],
    name: "LiquidityDeltaLengthMismatch",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "amount0Due",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "amount1Due",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "maxAmount0",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "maxAmount1",
        type: "uint256",
      },
    ],
    name: "MaxAmountExceeded",
    type: "error",
  },
  {
    inputs: [],
    name: "NotWETH",
    type: "error",
  },
  {
    inputs: [],
    name: "ReentrancyGuardReentrantCall",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "refundValue",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "maxRefundValue",
        type: "uint256",
      },
    ],
    name: "RefundTooLarge",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "token",
        type: "address",
      },
    ],
    name: "SafeERC20FailedOperation",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "scaleDiffE6",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "maxScaleDiffE6",
        type: "uint256",
      },
    ],
    name: "ScaleDiffTooLarge",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "bytes[]",
        name: "results",
        type: "bytes[]",
      },
      {
        internalType: "enum ISequence.StepStatus[]",
        name: "statuses",
        type: "uint8[]",
      },
    ],
    name: "SequenceFailed",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "int256",
        name: "binIdx",
        type: "int256",
      },
      {
        internalType: "uint256",
        name: "shares",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "minimum",
        type: "uint256",
      },
    ],
    name: "SharesBelowMinimum",
    type: "error",
  },
  {
    inputs: [],
    name: "UnexpectedEth",
    type: "error",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "unused",
        type: "uint256",
      },
    ],
    name: "UnusedEth",
    type: "error",
  },
  {
    inputs: [],
    name: "ZeroInput",
    type: "error",
  },
  {
    inputs: [],
    name: "ZeroWeight",
    type: "error",
  },
  {
    anonymous: false,
    inputs: [
      {
        indexed: true,
        internalType: "address",
        name: "caller",
        type: "address",
      },
      {
        indexed: false,
        internalType: "uint256",
        name: "index",
        type: "uint256",
      },
      {
        indexed: false,
        internalType: "bytes4",
        name: "selector",
        type: "bytes4",
      },
      {
        indexed: false,
        internalType: "bytes",
        name: "reason",
        type: "bytes",
      },
    ],
    name: "SequenceStepFailed",
    type: "event",
  },
  {
    anonymous: false,
    inputs: [
      {
        indexed: true,
        internalType: "address",
        name: "sender",
        type: "address",
      },
      {
        indexed: true,
        internalType: "address",
        name: "pool",
        type: "address",
      },
      {
        indexed: true,
        internalType: "address",
        name: "owner",
        type: "address",
      },
      {
        indexed: false,
        internalType: "uint80",
        name: "salt",
        type: "uint80",
      },
      {
        indexed: false,
        internalType: "uint256",
        name: "swapCount",
        type: "uint256",
      },
      {
        indexed: false,
        internalType: "int256",
        name: "swapDelta0",
        type: "int256",
      },
      {
        indexed: false,
        internalType: "int256",
        name: "swapDelta1",
        type: "int256",
      },
      {
        indexed: false,
        internalType: "uint256",
        name: "amount0Deposited",
        type: "uint256",
      },
      {
        indexed: false,
        internalType: "uint256",
        name: "amount1Deposited",
        type: "uint256",
      },
      {
        indexed: false,
        internalType: "uint256",
        name: "deviationE6",
        type: "uint256",
      },
    ],
    name: "ZapIn",
    type: "event",
  },
  {
    inputs: [
      {
        components: [
          {
            internalType: "address",
            name: "pool",
            type: "address",
          },
          {
            internalType: "address",
            name: "owner",
            type: "address",
          },
          {
            internalType: "uint80",
            name: "salt",
            type: "uint80",
          },
          {
            components: [
              {
                internalType: "int256[]",
                name: "binIdxs",
                type: "int256[]",
              },
              {
                internalType: "uint256[]",
                name: "shares",
                type: "uint256[]",
              },
            ],
            internalType: "struct LiquidityDelta",
            name: "weights",
            type: "tuple",
          },
          {
            internalType: "uint256",
            name: "amount0In",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "amount1In",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "minAmount0Deposited",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "minAmount1Deposited",
            type: "uint256",
          },
          {
            internalType: "uint128",
            name: "minSellPriceX64",
            type: "uint128",
          },
          {
            internalType: "uint128",
            name: "maxBuyPriceX64",
            type: "uint128",
          },
          {
            internalType: "uint32",
            name: "maxDeviationE6",
            type: "uint32",
          },
          {
            internalType: "uint256",
            name: "maxRefundValue",
            type: "uint256",
          },
          {
            internalType: "uint32",
            name: "maxScaleDiffE6",
            type: "uint32",
          },
          {
            internalType: "bool",
            name: "skipSmallBins",
            type: "bool",
          },
          {
            internalType: "bool",
            name: "valueWeights",
            type: "bool",
          },
          {
            components: [
              {
                internalType: "int16",
                name: "minimalCurBin",
                type: "int16",
              },
              {
                internalType: "uint104",
                name: "minimalPosition",
                type: "uint104",
              },
              {
                internalType: "int16",
                name: "maximalCurBin",
                type: "int16",
              },
              {
                internalType: "uint104",
                name: "maximalPosition",
                type: "uint104",
              },
            ],
            internalType: "struct IMetricOmmPoolLiquidityAdder.BinPositionBounds",
            name: "binPositionBounds",
            type: "tuple",
          },
          {
            internalType: "address",
            name: "refundTo",
            type: "address",
          },
          {
            internalType: "uint256",
            name: "deadline",
            type: "uint256",
          },
          {
            internalType: "bytes",
            name: "swapExtensionData",
            type: "bytes",
          },
          {
            internalType: "bytes",
            name: "liquidityExtensionData",
            type: "bytes",
          },
        ],
        internalType: "struct IMetricOmmPoolLiquidityZap.ZapInParams",
        name: "params",
        type: "tuple",
      },
    ],
    name: "estimateZapSwap",
    outputs: [
      {
        internalType: "bool",
        name: "swapNeeded",
        type: "bool",
      },
      {
        internalType: "bool",
        name: "zeroForOne",
        type: "bool",
      },
      {
        internalType: "uint256",
        name: "amountIn",
        type: "uint256",
      },
    ],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "amount0Delta",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "amount1Delta",
        type: "uint256",
      },
      {
        internalType: "bytes",
        name: "",
        type: "bytes",
      },
    ],
    name: "metricOmmModifyLiquidityCallback",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "int256",
        name: "amount0Delta",
        type: "int256",
      },
      {
        internalType: "int256",
        name: "amount1Delta",
        type: "int256",
      },
      {
        internalType: "bytes",
        name: "",
        type: "bytes",
      },
    ],
    name: "metricOmmSwapCallback",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "bytes[]",
        name: "data",
        type: "bytes[]",
      },
    ],
    name: "multicall",
    outputs: [
      {
        internalType: "bytes[]",
        name: "results",
        type: "bytes[]",
      },
    ],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "token",
        type: "address",
      },
      {
        internalType: "uint256",
        name: "amount",
        type: "uint256",
      },
    ],
    name: "pull",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [],
    name: "refundETH",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "minGas",
        type: "uint256",
      },
    ],
    name: "requireGas",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "token",
        type: "address",
      },
      {
        internalType: "uint256",
        name: "value",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "deadline",
        type: "uint256",
      },
      {
        internalType: "uint8",
        name: "v",
        type: "uint8",
      },
      {
        internalType: "bytes32",
        name: "r",
        type: "bytes32",
      },
      {
        internalType: "bytes32",
        name: "s",
        type: "bytes32",
      },
    ],
    name: "selfPermit",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "token",
        type: "address",
      },
      {
        internalType: "uint256",
        name: "nonce",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "expiry",
        type: "uint256",
      },
      {
        internalType: "uint8",
        name: "v",
        type: "uint8",
      },
      {
        internalType: "bytes32",
        name: "r",
        type: "bytes32",
      },
      {
        internalType: "bytes32",
        name: "s",
        type: "bytes32",
      },
    ],
    name: "selfPermitAllowed",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "token",
        type: "address",
      },
      {
        internalType: "uint256",
        name: "nonce",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "expiry",
        type: "uint256",
      },
      {
        internalType: "uint8",
        name: "v",
        type: "uint8",
      },
      {
        internalType: "bytes32",
        name: "r",
        type: "bytes32",
      },
      {
        internalType: "bytes32",
        name: "s",
        type: "bytes32",
      },
    ],
    name: "selfPermitAllowedIfNecessary",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "token",
        type: "address",
      },
      {
        internalType: "uint256",
        name: "value",
        type: "uint256",
      },
      {
        internalType: "uint256",
        name: "deadline",
        type: "uint256",
      },
      {
        internalType: "uint8",
        name: "v",
        type: "uint8",
      },
      {
        internalType: "bytes32",
        name: "r",
        type: "bytes32",
      },
      {
        internalType: "bytes32",
        name: "s",
        type: "bytes32",
      },
    ],
    name: "selfPermitIfNecessary",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        components: [
          {
            internalType: "bytes",
            name: "data",
            type: "bytes",
          },
          {
            internalType: "enum ISequence.OnStepSuccess",
            name: "onSuccess",
            type: "uint8",
          },
          {
            internalType: "enum ISequence.OnStepFailure",
            name: "onFailure",
            type: "uint8",
          },
        ],
        internalType: "struct ISequence.SequenceCall[]",
        name: "calls",
        type: "tuple[]",
      },
    ],
    name: "sequence",
    outputs: [
      {
        internalType: "bytes[]",
        name: "results",
        type: "bytes[]",
      },
      {
        internalType: "enum ISequence.StepStatus[]",
        name: "statuses",
        type: "uint8[]",
      },
    ],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "token",
        type: "address",
      },
      {
        internalType: "uint256",
        name: "amountMinimum",
        type: "uint256",
      },
      {
        internalType: "address",
        name: "recipient",
        type: "address",
      },
    ],
    name: "sweepToken",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "vault",
        type: "address",
      },
      {
        internalType: "address",
        name: "recipient",
        type: "address",
      },
    ],
    name: "unwrapERC4626",
    outputs: [
      {
        internalType: "uint256",
        name: "assets",
        type: "uint256",
      },
    ],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "uint256",
        name: "amountMinimum",
        type: "uint256",
      },
      {
        internalType: "address",
        name: "recipient",
        type: "address",
      },
    ],
    name: "unwrapWETH9",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        internalType: "address",
        name: "vault",
        type: "address",
      },
      {
        internalType: "address",
        name: "recipient",
        type: "address",
      },
    ],
    name: "wrapERC4626",
    outputs: [
      {
        internalType: "uint256",
        name: "shares",
        type: "uint256",
      },
    ],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [],
    name: "wrapETH",
    outputs: [],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        components: [
          {
            internalType: "address",
            name: "pool",
            type: "address",
          },
          {
            internalType: "address",
            name: "owner",
            type: "address",
          },
          {
            internalType: "uint80",
            name: "salt",
            type: "uint80",
          },
          {
            components: [
              {
                internalType: "int256[]",
                name: "binIdxs",
                type: "int256[]",
              },
              {
                internalType: "uint256[]",
                name: "shares",
                type: "uint256[]",
              },
            ],
            internalType: "struct LiquidityDelta",
            name: "weights",
            type: "tuple",
          },
          {
            internalType: "uint256",
            name: "amount0In",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "amount1In",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "minAmount0Deposited",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "minAmount1Deposited",
            type: "uint256",
          },
          {
            internalType: "uint128",
            name: "minSellPriceX64",
            type: "uint128",
          },
          {
            internalType: "uint128",
            name: "maxBuyPriceX64",
            type: "uint128",
          },
          {
            internalType: "uint32",
            name: "maxDeviationE6",
            type: "uint32",
          },
          {
            internalType: "uint256",
            name: "maxRefundValue",
            type: "uint256",
          },
          {
            internalType: "uint32",
            name: "maxScaleDiffE6",
            type: "uint32",
          },
          {
            internalType: "bool",
            name: "skipSmallBins",
            type: "bool",
          },
          {
            internalType: "bool",
            name: "valueWeights",
            type: "bool",
          },
          {
            components: [
              {
                internalType: "int16",
                name: "minimalCurBin",
                type: "int16",
              },
              {
                internalType: "uint104",
                name: "minimalPosition",
                type: "uint104",
              },
              {
                internalType: "int16",
                name: "maximalCurBin",
                type: "int16",
              },
              {
                internalType: "uint104",
                name: "maximalPosition",
                type: "uint104",
              },
            ],
            internalType: "struct IMetricOmmPoolLiquidityAdder.BinPositionBounds",
            name: "binPositionBounds",
            type: "tuple",
          },
          {
            internalType: "address",
            name: "refundTo",
            type: "address",
          },
          {
            internalType: "uint256",
            name: "deadline",
            type: "uint256",
          },
          {
            internalType: "bytes",
            name: "swapExtensionData",
            type: "bytes",
          },
          {
            internalType: "bytes",
            name: "liquidityExtensionData",
            type: "bytes",
          },
        ],
        internalType: "struct IMetricOmmPoolLiquidityZap.ZapInParams",
        name: "params",
        type: "tuple",
      },
    ],
    name: "zapIn",
    outputs: [
      {
        components: [
          {
            internalType: "uint256",
            name: "swapCount",
            type: "uint256",
          },
          {
            internalType: "int256",
            name: "swapDelta0",
            type: "int256",
          },
          {
            internalType: "int256",
            name: "swapDelta1",
            type: "int256",
          },
          {
            internalType: "uint256",
            name: "amount0Deposited",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "amount1Deposited",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "refund0",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "refund1",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "deviationE6",
            type: "uint256",
          },
          {
            internalType: "uint256[]",
            name: "shares",
            type: "uint256[]",
          },
        ],
        internalType: "struct IMetricOmmPoolLiquidityZap.ZapInResult",
        name: "",
        type: "tuple",
      },
    ],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [
      {
        components: [
          {
            internalType: "address",
            name: "pool",
            type: "address",
          },
          {
            internalType: "address",
            name: "owner",
            type: "address",
          },
          {
            internalType: "uint80",
            name: "salt",
            type: "uint80",
          },
          {
            components: [
              {
                internalType: "int256[]",
                name: "binIdxs",
                type: "int256[]",
              },
              {
                internalType: "uint256[]",
                name: "shares",
                type: "uint256[]",
              },
            ],
            internalType: "struct LiquidityDelta",
            name: "weights",
            type: "tuple",
          },
          {
            internalType: "uint256",
            name: "amount0In",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "amount1In",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "minAmount0Deposited",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "minAmount1Deposited",
            type: "uint256",
          },
          {
            internalType: "uint128",
            name: "minSellPriceX64",
            type: "uint128",
          },
          {
            internalType: "uint128",
            name: "maxBuyPriceX64",
            type: "uint128",
          },
          {
            internalType: "uint32",
            name: "maxDeviationE6",
            type: "uint32",
          },
          {
            internalType: "uint256",
            name: "maxRefundValue",
            type: "uint256",
          },
          {
            internalType: "uint32",
            name: "maxScaleDiffE6",
            type: "uint32",
          },
          {
            internalType: "bool",
            name: "skipSmallBins",
            type: "bool",
          },
          {
            internalType: "bool",
            name: "valueWeights",
            type: "bool",
          },
          {
            components: [
              {
                internalType: "int16",
                name: "minimalCurBin",
                type: "int16",
              },
              {
                internalType: "uint104",
                name: "minimalPosition",
                type: "uint104",
              },
              {
                internalType: "int16",
                name: "maximalCurBin",
                type: "int16",
              },
              {
                internalType: "uint104",
                name: "maximalPosition",
                type: "uint104",
              },
            ],
            internalType: "struct IMetricOmmPoolLiquidityAdder.BinPositionBounds",
            name: "binPositionBounds",
            type: "tuple",
          },
          {
            internalType: "address",
            name: "refundTo",
            type: "address",
          },
          {
            internalType: "uint256",
            name: "deadline",
            type: "uint256",
          },
          {
            internalType: "bytes",
            name: "swapExtensionData",
            type: "bytes",
          },
          {
            internalType: "bytes",
            name: "liquidityExtensionData",
            type: "bytes",
          },
        ],
        internalType: "struct IMetricOmmPoolLiquidityZap.ZapInParams",
        name: "params",
        type: "tuple",
      },
    ],
    name: "zapInThisPayer",
    outputs: [
      {
        components: [
          {
            internalType: "uint256",
            name: "swapCount",
            type: "uint256",
          },
          {
            internalType: "int256",
            name: "swapDelta0",
            type: "int256",
          },
          {
            internalType: "int256",
            name: "swapDelta1",
            type: "int256",
          },
          {
            internalType: "uint256",
            name: "amount0Deposited",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "amount1Deposited",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "refund0",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "refund1",
            type: "uint256",
          },
          {
            internalType: "uint256",
            name: "deviationE6",
            type: "uint256",
          },
          {
            internalType: "uint256[]",
            name: "shares",
            type: "uint256[]",
          },
        ],
        internalType: "struct IMetricOmmPoolLiquidityZap.ZapInResult",
        name: "",
        type: "tuple",
      },
    ],
    stateMutability: "payable",
    type: "function",
  },
  {
    stateMutability: "payable",
    type: "receive",
  },
] as const;
