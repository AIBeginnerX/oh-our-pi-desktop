import * as Schema from "effect/Schema";

export const encodeTitle = Schema.encodeSync(Schema.fromJsonString(Schema.String));
