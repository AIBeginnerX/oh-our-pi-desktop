/**
 * A remote URL safe to show to clients and store in snapshots. A pasted
 * `https://user:token@host/…` loses its userinfo and query; git still gets the
 * original. Non-URL remotes such as `git@host:owner/repo` pass through unchanged.
 */
export function redactRemoteUrl(remoteUrl: string): string {
  try {
    const url = new URL(remoteUrl);
    // Clone URLs have no legitimate query; when one is present it is a token.
    if (url.username.length === 0 && url.password.length === 0 && url.search.length === 0) {
      return remoteUrl;
    }
    url.username = "";
    url.password = "";
    url.search = "";
    return url.toString();
  } catch {
    return remoteUrl;
  }
}
