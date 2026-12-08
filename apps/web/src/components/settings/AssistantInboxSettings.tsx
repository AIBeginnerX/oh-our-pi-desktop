import {
  type AssistantInboxAccount,
  AssistantInboxLoginStartInput,
  AuthAccessWriteScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { useRef, useState } from "react";

import { useT } from "~/i18n";
import {
  assistantInbox,
  inboxCommandOptions,
  useAssistantInboxAccounts,
  useAssistantInboxEnabled,
} from "~/state/assistantInbox";
import { useEnvironmentSessionState } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

type LoginMethod = AssistantInboxLoginStartInput["method"];
const browserLogin = AssistantInboxLoginStartInput.fields.method.literals.find(
  (method) => method !== "phone",
);

function AccountRow({
  environmentId,
  account,
  refresh,
  canManageAccounts,
}: {
  environmentId: EnvironmentId;
  account: typeof AssistantInboxAccount.Type;
  refresh: () => void;
  canManageAccounts: boolean;
}) {
  const t = useT();
  return (
    <div className="space-y-3 border-b border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all text-sm font-medium">{account.label}</span>
        <span className="break-all text-xs text-muted-foreground">{account.connectorLabel}</span>
        <Badge variant="secondary">{t(account.loggedIn ? "Signed in" : "Signed out")}</Badge>
        {account.isDefault && <Badge variant="outline">{t("Default account")}</Badge>}
        <span className="text-xs text-muted-foreground">
          {t(account.autoWake ? "Auto-wake on" : "Auto-wake off")}
        </span>
      </div>
      {account.error && (
        <p role="status" className="text-sm">
          {t("The assistant account needs attention.")}
        </p>
      )}
      {canManageAccounts && (
        <AccountActions environmentId={environmentId} account={account} refresh={refresh} />
      )}
    </div>
  );
}

function AccountActions({
  environmentId,
  account,
  refresh,
}: {
  environmentId: EnvironmentId;
  account: typeof AssistantInboxAccount.Type;
  refresh: () => void;
}) {
  const t = useT();
  const setDefault = useAtomCommand(assistantInbox.setDefault, inboxCommandOptions);
  const loginStart = useAtomCommand(assistantInbox.loginStart, inboxCommandOptions);
  const loginFinish = useAtomCommand(assistantInbox.loginFinish, inboxCommandOptions);
  const logout = useAtomCommand(assistantInbox.logout, inboxCommandOptions);
  const remove = useAtomCommand(assistantInbox.remove, inboxCommandOptions);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [purge, setPurge] = useState(false);
  const [phoneEntry, setPhoneEntry] = useState(false);
  const [pending, setPending] = useState<LoginMethod | undefined>(account.pendingLogin);
  const [loginUrl, setLoginUrl] = useState<Redacted.Redacted<string>>();
  const phoneInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const base = { accountKey: account.accountKey };

  async function run(action: () => Promise<boolean>) {
    setBusy(true);
    setFailed(false);
    const success = await action();
    setFailed(!success);
    if (success) refresh();
    setBusy(false);
  }

  async function start(method: LoginMethod, phone?: Redacted.Redacted<string>) {
    setLoginUrl(undefined);
    await run(async () => {
      const result = await loginStart({
        environmentId,
        input: { ...base, method, ...(phone ? { phone } : {}) },
      });
      if (result._tag !== "Success") return false;
      if ("url" in result.value) {
        const url = URL.parse(Redacted.value(result.value.url));
        if (!url || url.protocol !== "https:" || url.username || url.password) return false;
        setLoginUrl(result.value.url);
      }
      setPhoneEntry(false);
      setPending(method);
      return true;
    });
  }

  function clearLogin() {
    setPhoneEntry(false);
    setPending(undefined);
    setLoginUrl(undefined);
    if (codeInput.current) codeInput.current.value = "";
  }

  const loginCodeLabel = t(pending === "phone" ? "Verification code" : "Redirect URL or code");

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {!account.isDefault && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(
                async () => (await setDefault({ environmentId, input: base }))._tag === "Success",
              )
            }
          >
            {t("Set default")}
          </Button>
        )}
        {account.loggedIn ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                if ((await logout({ environmentId, input: base }))._tag !== "Success") return false;
                clearLogin();
                return true;
              })
            }
          >
            {t("Sign out")}
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                clearLogin();
                setFailed(false);
                setPhoneEntry(true);
              }}
            >
              {t("Sign in by phone")}
            </Button>
            {browserLogin && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  clearLogin();
                  void start(browserLogin);
                }}
              >
                {t("Sign in with a browser")}
              </Button>
            )}
          </>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setPurge(false);
            setConfirmRemove(true);
          }}
        >
          {t("Remove account")}
        </Button>
        <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Remove assistant account?")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("This disconnects {account} from the inbox.", { account: account.label })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={purge} onCheckedChange={setPurge} />
              {t("Also delete message history")}
            </label>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                {t("Cancel")}
              </AlertDialogClose>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  setConfirmRemove(false);
                  void run(
                    async () =>
                      (await remove({ environmentId, input: { ...base, purge } }))._tag ===
                      "Success",
                  );
                }}
              >
                {t("Remove account")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      </div>
      {phoneEntry && !account.loggedIn && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const input = phoneInput.current;
            if (busy || !input || !input.value.trim()) return;
            const phone = Redacted.make(input.value.trim());
            input.value = "";
            void start("phone", phone);
          }}
        >
          <div className="min-w-0 flex-1 basis-48">
            <Input
              ref={phoneInput}
              type="tel"
              autoComplete="off"
              aria-label={t("Phone number")}
              placeholder={t("Phone number")}
              maxLength={256}
              required
              disabled={busy}
            />
          </div>
          <Button size="sm" type="submit" disabled={busy}>
            {t("Request code")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={clearLogin}>
            {t("Cancel")}
          </Button>
        </form>
      )}
      {pending && !account.loggedIn && (
        <div className="space-y-2">
          {loginUrl && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                window.open(Redacted.value(loginUrl), "_blank", "noopener,noreferrer");
                setLoginUrl(undefined);
              }}
            >
              {t("Open sign-in page")}
            </Button>
          )}
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const input = codeInput.current;
              if (busy || !input || !input.value.trim()) return;
              const code = Redacted.make(input.value.trim());
              input.value = "";
              setLoginUrl(undefined);
              void run(async () => {
                const result = await loginFinish({
                  environmentId,
                  input: { ...base, method: pending, code },
                });
                if (result._tag !== "Success") return false;
                clearLogin();
                return true;
              });
            }}
          >
            <div className="min-w-0 flex-1 basis-48">
              <Input
                ref={codeInput}
                type="password"
                autoComplete="off"
                aria-label={loginCodeLabel}
                placeholder={loginCodeLabel}
                maxLength={8192}
                required
                disabled={busy}
              />
            </div>
            <Button size="sm" type="submit" disabled={busy}>
              {t("Finish sign-in")}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={clearLogin}>
              {t("Cancel")}
            </Button>
          </form>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-sm">
          {t("The account change could not be completed.")}
        </p>
      )}
    </>
  );
}

function AccountSettingsContent({ environmentId }: { environmentId: EnvironmentId }) {
  const t = useT();
  const query = useAssistantInboxAccounts(environmentId);
  const session = useEnvironmentSessionState(environmentId);
  const canManageAccounts =
    session.data?.authenticated === true &&
    session.data.scopes?.includes(AuthAccessWriteScope) === true;
  const accounts = [...(query.data ?? [])].sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault),
  );

  return (
    <SettingsSection id="assistant-inbox" title={t("Assistant inbox")}>
      <p className="p-3 text-sm text-muted-foreground">
        {t("Auto-wake is set in the server’s connector file.")}
      </p>
      {query.error && (
        <p role="alert" className="px-3 text-sm">
          {t("Assistant accounts could not be loaded.")}
        </p>
      )}
      {!accounts.length && query.isSuccess && (
        <p className="px-3 text-sm">{t("No assistant accounts yet.")}</p>
      )}
      {accounts.map((account) => (
        <AccountRow
          key={account.accountKey}
          environmentId={environmentId}
          account={account}
          refresh={query.refresh}
          canManageAccounts={canManageAccounts}
        />
      ))}
      {canManageAccounts ? (
        <AddAccountForm environmentId={environmentId} refresh={query.refresh} />
      ) : !session.isPending ? (
        <p className="p-3 text-sm text-muted-foreground">
          {t("Manage accounts from a full-access session, such as this computer’s desktop app.")}
        </p>
      ) : null}
    </SettingsSection>
  );
}

function AddAccountForm({
  environmentId,
  refresh,
}: {
  environmentId: EnvironmentId;
  refresh: () => void;
}) {
  const t = useT();
  const add = useAtomCommand(assistantInbox.add, inboxCommandOptions);
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="p-3">
      {expanded ? (
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (adding) return;
            const form = new FormData(event.currentTarget);
            const id = String(form.get("id") ?? "").trim();
            const label = String(form.get("label") ?? "").trim();
            const connectorId = String(form.get("connectorId") ?? "").trim();
            if (!id) return;
            setAdding(true);
            setFailed(false);
            const result = await add({
              environmentId,
              input: { id, ...(label ? { label } : {}), ...(connectorId ? { connectorId } : {}) },
            });
            if (result._tag === "Success") {
              setExpanded(false);
              refresh();
            } else setFailed(true);
            setAdding(false);
          }}
        >
          <Input
            name="id"
            aria-label={t("Account ID")}
            placeholder={t("Account ID")}
            required
            disabled={adding}
          />
          <Input
            name="label"
            aria-label={t("Account label (optional)")}
            placeholder={t("Account label (optional)")}
            disabled={adding}
          />
          <Input
            name="connectorId"
            aria-label={t("Connector ID (when needed)")}
            placeholder={t("Connector ID (when needed)")}
            disabled={adding}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={adding}>
              {t("Add account")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={adding}
              onClick={() => {
                setExpanded(false);
                setFailed(false);
              }}
            >
              {t("Cancel")}
            </Button>
          </div>
          {failed && (
            <p role="alert" className="text-sm">
              {t("The assistant account could not be added.")}
            </p>
          )}
        </form>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setExpanded(true)}>
          {t("Add account")}
        </Button>
      )}
    </div>
  );
}

export function AssistantInboxSettings() {
  const { environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const enabled = useAssistantInboxEnabled(environmentId);
  return environmentId && enabled ? (
    <AccountSettingsContent key={environmentId} environmentId={environmentId} />
  ) : null;
}
