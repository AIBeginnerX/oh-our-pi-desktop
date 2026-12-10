/**
 * What a session without `orchestration:operate` may read from a workspace.
 *
 * Such a session ("view only") must not be able to read this computer's credentials or reach
 * anything that runs code, even if its token is stolen. The checks here need no filesystem: they
 * judge paths as strings. Callers pass real paths (symlinks resolved) as well as requested ones,
 * and add the one check that needs git (ignored files) themselves.
 *
 * @module readOnlySessionFilePolicy
 */

export interface ReadOnlySessionFilePolicyContext {
  /** Real path of the user's home directory. */
  readonly homeDir: string;
  /** Real paths of the server's own state directories (settings, database, tokens). */
  readonly stateDirs: ReadonlyArray<string>;
}

const SECRET_FILE_NAMES = new Set([
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".git-credentials",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "id_ecdsa_sk",
  "id_ed25519_sk",
  "credentials.json",
  ".credentials.json",
  ".envrc",
  ".htpasswd",
  ".pgpass",
  ".vault-token",
]);
const SECRET_FILE_EXTENSIONS = [
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".keystore",
  ".jks",
  ".tfstate",
  ".tfstate.backup",
];
const SECRET_DIRECTORY_NAMES = new Set([".ssh", ".aws", ".gnupg", ".kube", ".terraform", ".azure"]);

const toComponents = (path: string) =>
  path
    .split(/[\\/]+/u)
    .filter((component) => component.length > 0 && component !== ".")
    .map((component) => component.toLowerCase());

const isSecretFileName = (name: string, parent: string | undefined) =>
  SECRET_FILE_NAMES.has(name) ||
  name === ".env" ||
  name.startsWith(".env.") ||
  SECRET_FILE_EXTENSIONS.some((extension) => name.endsWith(extension)) ||
  (name.startsWith("service-account") && name.endsWith(".json")) ||
  name.startsWith("secrets.") ||
  (name === "auth.json" && parent === ".codex");

/** Whether any directory element of `components` names git metadata or a credential store. */
const hasDeniedDirectory = (components: ReadonlyArray<string>) =>
  components.some(
    (component, index) =>
      component === ".git" ||
      SECRET_DIRECTORY_NAMES.has(component) ||
      (component === ".config" &&
        (components[index + 1] === "gh" || components[index + 1] === "gcloud")) ||
      (component === ".docker" && components[index + 1] === "config.json"),
  );

/**
 * Whether a path under a workspace root (relative, or a real path made relative to the real
 * root) is git metadata, a credential store, or a file that conventionally holds a secret.
 */
export const isDeniedWorkspaceRelativePath = (relativePath: string): boolean => {
  const components = toComponents(relativePath);
  const name = components.at(-1);
  return (
    hasDeniedDirectory(components) ||
    (name !== undefined && isSecretFileName(name, components.at(-2)))
  );
};

const isInsideOrSame = (parent: string, candidate: string) => {
  const parentComponents = toComponents(parent);
  const candidateComponents = toComponents(candidate);
  return (
    candidateComponents.length >= parentComponents.length &&
    parentComponents.every((component, index) => candidateComponents[index] === component)
  );
};

/** Whether a real absolute path is inside one of the server's own state directories. */
export const isInsideServerStateDirectory = (
  realPath: string,
  context: ReadOnlySessionFilePolicyContext,
): boolean => context.stateDirs.some((stateDir) => isInsideOrSame(stateDir, realPath));

/**
 * Whether no file of this workspace may be read: the root is the home directory or one of its
 * ancestors (it would expose everything in the home), sits inside the server's state, or is
 * itself a git or credential directory.
 */
export const isDeniedWorkspaceRoot = (
  realRoot: string,
  context: ReadOnlySessionFilePolicyContext,
): boolean =>
  isInsideOrSame(realRoot, context.homeDir) ||
  isInsideServerStateDirectory(realRoot, context) ||
  hasDeniedDirectory(toComponents(realRoot));
