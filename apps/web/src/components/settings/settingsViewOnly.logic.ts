import { anyEnvironmentCanOperate, type EnvironmentAccessTiers } from "../environmentOperate.logic";

/** The one line shown above a settings page this device may read but not change. */
export const SETTINGS_VIEW_ONLY_NOTICE =
  "This device can only view, so settings can't be changed here.";

/** Stands in for a page whose values the server does not send to a device that can only view. */
export const SETTINGS_WITHHELD_NOTICE =
  "The server doesn't share these settings with a device that can only view.";

/**
 * Whether the settings in this scope are read-only on this device: the scope has connected
 * environments and none of them lets this device operate. A tier that is not known yet counts as
 * operating, so a device that can operate never sees the page flash read-only while it loads, and
 * a scope that mixes environments stays editable (the server refuses the ones that cannot).
 */
export function settingsScopeIsViewOnly(
  tiers: EnvironmentAccessTiers,
  environmentIds: ReadonlyArray<string>,
): boolean {
  return environmentIds.length > 0 && !anyEnvironmentCanOperate(tiers, environmentIds);
}

/**
 * Whether the notice shows above this page. The providers page already says so itself, next to
 * the list it locks.
 */
export function settingsViewOnlyNoticeVisible(viewOnly: boolean, pathname: string): boolean {
  return viewOnly && pathname !== "/settings/providers";
}

/**
 * Whether a row's control is locked: the scope is read-only here and the row writes to the
 * server (it names server setting keys, or is marked as a server row).
 */
export function settingsRowIsLocked(input: {
  readonly viewOnly: boolean;
  readonly serverScoped: boolean;
  readonly writesServer: boolean;
  readonly settingKeyCount: number;
}): boolean {
  return input.viewOnly && (input.serverScoped || input.writesServer || input.settingKeyCount > 0);
}
