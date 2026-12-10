import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * Remote devices pair with a runtime mode ceiling unless the pairing grants full access.
 *
 * `auth_pairing_links.full_access` defaults to 0, so a pairing link issued before this column
 * existed and not yet redeemed is read as the restricted default. `auth_sessions` gets a nullable
 * ceiling; NULL means no ceiling, which keeps every session issued earlier exactly as it was.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const pairingLinkColumns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(auth_pairing_links)
  `;
  if (!pairingLinkColumns.some((column) => column.name === "full_access")) {
    yield* sql`
      ALTER TABLE auth_pairing_links
      ADD COLUMN full_access INTEGER NOT NULL DEFAULT 0
    `;
  }

  const sessionColumns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(auth_sessions)
  `;
  if (!sessionColumns.some((column) => column.name === "runtime_mode_ceiling")) {
    yield* sql`
      ALTER TABLE auth_sessions
      ADD COLUMN runtime_mode_ceiling TEXT
    `;
  }
});
