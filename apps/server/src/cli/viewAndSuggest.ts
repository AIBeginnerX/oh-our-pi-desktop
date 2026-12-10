import { AuthViewAndSuggestScopes } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Flag } from "effect/unstable/cli";

export const viewAndSuggestFlag = Flag.Boolean("view-and-suggest").pipe(
  Flag.withDescription(
    "Pair a device that can view and suggest only: it reads threads and proposes messages, and nothing runs until an operating session approves it. Needs --label (the device name) and cannot combine with --full-access.",
  ),
  Flag.withDefault(false),
);

export class ViewAndSuggestOptionsError extends Schema.TaggedError<ViewAndSuggestOptionsError>()(
  "ViewAndSuggestOptionsError",
  { reason: Schema.Literals(["label-required", "full-access"]) },
) {
  override get message(): string {
    return this.reason === "label-required"
      ? "--view-and-suggest needs --label with the device's name."
      : "--view-and-suggest cannot be combined with --full-access.";
  }
}

/** The scopes and label a "view and suggest" link carries, or why the flags are refused. */
export const resolveViewAndSuggestLink = (input: {
  readonly label: Option.Option<string>;
  readonly fullAccess: boolean;
}) =>
  input.fullAccess
    ? Effect.fail(new ViewAndSuggestOptionsError({ reason: "full-access" }))
    : Option.isSome(input.label) && input.label.value.trim().length > 0
      ? Effect.succeed({ scopes: AuthViewAndSuggestScopes, label: input.label.value.trim() })
      : Effect.fail(new ViewAndSuggestOptionsError({ reason: "label-required" }));

export type ViewAndSuggestLink = Effect.Success<ReturnType<typeof resolveViewAndSuggestLink>>;
