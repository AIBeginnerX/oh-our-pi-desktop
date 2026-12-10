import { describe, expect, it } from "vite-plus/test";

import {
  settingsRowIsLocked,
  settingsScopeIsViewOnly,
  settingsViewOnlyNoticeVisible,
} from "./settingsViewOnly.logic";

describe("settingsScopeIsViewOnly", () => {
  it("is read-only only when every connected environment is known not to operate", () => {
    expect(settingsScopeIsViewOnly({ a: "view" }, ["a"])).toBe(true);
    expect(settingsScopeIsViewOnly({ a: "suggest", b: "view" }, ["a", "b"])).toBe(true);
  });

  it("stays editable for devices that operate, in either tier", () => {
    expect(settingsScopeIsViewOnly({ a: "full" }, ["a"])).toBe(false);
    expect(settingsScopeIsViewOnly({ a: "limited" }, ["a"])).toBe(false);
  });

  it("stays editable while a tier is loading or the scope has no environment", () => {
    expect(settingsScopeIsViewOnly({ a: null }, ["a"])).toBe(false);
    expect(settingsScopeIsViewOnly({}, ["a"])).toBe(false);
    expect(settingsScopeIsViewOnly({}, [])).toBe(false);
  });

  it("stays editable when any selected environment can operate", () => {
    expect(settingsScopeIsViewOnly({ a: "view", b: "full" }, ["a", "b"])).toBe(false);
    expect(settingsScopeIsViewOnly({ a: "view", b: null }, ["a", "b"])).toBe(false);
  });
});

describe("settingsViewOnlyNoticeVisible", () => {
  it("shows on pages that write to the server, but not twice on providers", () => {
    expect(settingsViewOnlyNoticeVisible(true, "/settings/general")).toBe(true);
    expect(settingsViewOnlyNoticeVisible(true, "/settings/providers")).toBe(false);
    expect(settingsViewOnlyNoticeVisible(false, "/settings/general")).toBe(false);
  });
});

describe("settingsRowIsLocked", () => {
  const row = { viewOnly: true, serverScoped: false, writesServer: false, settingKeyCount: 0 };

  it("locks rows that write to the server", () => {
    expect(settingsRowIsLocked({ ...row, serverScoped: true })).toBe(true);
    expect(settingsRowIsLocked({ ...row, writesServer: true })).toBe(true);
    expect(settingsRowIsLocked({ ...row, settingKeyCount: 2 })).toBe(true);
  });

  it("leaves rows saved on this device alone", () => {
    expect(settingsRowIsLocked(row)).toBe(false);
  });

  it("locks nothing when the scope can be operated", () => {
    expect(settingsRowIsLocked({ ...row, viewOnly: false, serverScoped: true })).toBe(false);
  });
});
