import type { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

export interface AccountSwitchProbeInput {
  readonly threadId: ThreadId;
  readonly instanceId: ProviderInstanceId;
  readonly model: string | undefined;
}

type Checker = (input: AccountSwitchProbeInput) => Effect.Effect<boolean>;

export class AccountSwitchProbe extends Context.Service<
  AccountSwitchProbe,
  {
    readonly canSwitch: Checker;
    readonly setChecker: (checker: Checker | undefined) => Effect.Effect<void>;
  }
>()("t3/provider/Services/AccountSwitchProbe") {
  static readonly layer = Layer.effect(
    AccountSwitchProbe,
    Effect.gen(function* () {
      const checker = yield* Ref.make<Checker | undefined>(undefined);
      return {
        canSwitch: (input) =>
          Ref.get(checker).pipe(Effect.flatMap((check) => check?.(input) ?? Effect.succeed(false))),
        setChecker: (check) => Ref.set(checker, check),
      } satisfies AccountSwitchProbe["Service"];
    }),
  );
}
