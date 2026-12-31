import * as Schema from "effect/Schema";

export const ApiBalanceAmount = Schema.String.check(
  Schema.isPattern(/^-?\d{1,24}(?:\.\d{1,12})?$/u),
);
export const ApiBalance = Schema.Union([
  Schema.Struct({ status: Schema.Literal("failed") }),
  Schema.Struct({
    status: Schema.Literal("reported"),
    available: Schema.Boolean,
    balances: Schema.Array(
      Schema.Struct({
        currency: Schema.Literals(["CNY", "USD"]),
        total: ApiBalanceAmount,
        toppedUp: ApiBalanceAmount,
        granted: ApiBalanceAmount,
      }),
    ),
  }),
]);
