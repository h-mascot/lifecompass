import { useDraft, DraftStatus } from "./Drafts";
import { SourceSettings, useReview } from "./AgentReview";
import { useEffect, useState } from "react";
import { api } from "@/lib/client";

import { permissions } from "@/lib/agent/permissions.mjs";
const modelScopes = new Set([
  "alignment:check",
  "drift:read",
  "recommendations:read",
  "assessment:run",
]);
type Access = {
  tokens: {
    id: string;
    agent: string;
    scopes: (keyof typeof permissions)[];
    expires_at: string;
    expired: boolean;
    revoked_at: string | null;
  }[];
  activity: {
    token_id: string;
    agent: string;
    tool: string;
    target_ids: string[];
    outcome: string;
    happened_at: string;
  }[];
};

export default function AgentSettings() {
  const { configured } = useReview();
  const available = (scope: string) => configured || !modelScopes.has(scope);
  const draft = useDraft("token", {
    agent: "",
    days: "30",
    scopes: [] as string[],
  });
  const { agent, days } = draft.values;
  const scopes = draft.values.scopes.filter(available);
  const exclusive = scopes.includes("assessment:submit");
  const [access, setAccess] = useState<Access>();
  const [secret, show] = useState("");
  const [busy, setBusy] = useState(true);
  const [message, say] = useState("");

  async function refresh() {
    setBusy(true);
    try {
      setAccess(await api("agent-tokens"));
    } catch {
      say("Could not load agent access. Try refreshing.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);

  async function change(action: string, body: object) {
    setBusy(true);
    say("");
    show("");
    try {
      const result = await api(action, body);
      if (result.token) {
        show(result.token);
        draft.commit();
      } else say("Token revoked");
      await refresh();
    } catch (error) {
      say(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="no-print">
      <small>Settings</small>
      <h1>Agent access</h1>
      <div hidden={!!secret}>
        <SourceSettings />
      </div>
      {secret ? (
        <div className="panel">
          <h2>Save your token now</h2>
          <p>This is the only time you’ll see it. Keep it private.</p>
          <input
            aria-label="New token"
            value={secret}
            readOnly
            autoComplete="off"
            onFocus={(e) => e.currentTarget.select()}
          />
          <div className="row">
            <button
              className="primary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(secret);
                  say("Token copied");
                } catch {
                  say("Select the token and copy it manually.");
                }
              }}
            >
              Copy token
            </button>
            <button
              onClick={() => {
                show("");
                say("");
              }}
            >
              Done
            </button>
          </div>
        </div>
      ) : (
        <form
          className="panel"
          onSubmit={(e) => {
            e.preventDefault();
            if (!scopes.length) return say("Select at least one permission.");
            void change("agent-tokens", {
              agent,
              days: Number(days),
              scopes,
            });
          }}
        >
          <div className="grid">
            <div>
              <label>
                Agent name
                <input
                  name="agent"
                  disabled={busy}
                  value={agent}
                  onChange={(e) => draft.edit({ agent: e.target.value })}
                  maxLength={80}
                  required
                  placeholder="Reflection coach"
                />
              </label>
              <label>
                Expires after
                <select
                  name="days"
                  aria-label="Expires after"
                  disabled={busy}
                  value={days}
                  onChange={(e) => draft.edit({ days: e.target.value })}
                >
                  {[1, 7, 30, 90, 365].map((d) => (
                    <option key={d} value={d}>
                      {d} {d === 1 ? "day" : "days"}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <fieldset>
              <legend>Permissions</legend>
              <p className="muted">
                Use a separate token for a blind assessor. It can read prompts
                and submit evidence, but cannot read your answers.
              </p>
              {Object.entries(permissions)
                .filter(([scope]) => available(scope))
                .map(([scope, label]) => (
                  <label className="permission" key={scope}>
                    <input
                      type="checkbox"
                      name="scope"
                      value={scope}
                      disabled={
                        busy || (exclusive && scope !== "assessment:submit")
                      }
                      checked={scopes.includes(scope)}
                      onChange={(e) =>
                        draft.edit({
                          scopes: !e.target.checked
                            ? scopes.filter((s) => s !== scope)
                            : scope === "assessment:submit"
                              ? [scope]
                              : [...scopes, scope],
                        })
                      }
                    />
                    <span>{label}</span>
                  </label>
                ))}
            </fieldset>
          </div>
          <div className="row">
            <button className="primary" disabled={busy}>
              Create token
            </button>
            <DraftStatus draft={draft} />
          </div>
        </form>
      )}
      <p role="status" className="status">
        {message}
      </p>
      <h2>Your tokens</h2>
      {access?.tokens.length === 0 && <p>No tokens yet.</p>}
      {access?.tokens.map((token) => (
        <div key={token.id} className="entry">
          <div className="row">
            <strong>{token.agent}</strong>
            <small>{token.id.slice(0, 8)}</small>
            {token.revoked_at ? (
              "Revoked"
            ) : token.expired ? (
              "Expired"
            ) : (
              <>
                <span>
                  Expires {new Date(token.expires_at).toLocaleDateString()}
                </span>
                <button
                  style={{ marginLeft: "auto" }}
                  disabled={busy}
                  onClick={() => change("revoke-agent-token", { id: token.id })}
                >
                  Revoke
                </button>
              </>
            )}
          </div>
          <div className="muted">
            {token.scopes.map((s) => permissions[s]).join(" · ")}
          </div>
        </div>
      ))}
      <div className="row">
        <h2>Recent activity</h2>
        <button disabled={busy} onClick={refresh}>
          Refresh
        </button>
      </div>
      {access?.activity.length === 0 && <p>No activity yet.</p>}
      {access?.activity.map((event, i) => (
        <p key={i}>
          <strong>{event.agent}</strong> · {event.token_id.slice(0, 8)} ·{" "}
          {event.tool} ·{" "}
          {event.outcome === "ok" ? "OK" : "Failed (" + event.outcome + ")"}
          <br />
          <span className="muted">
            {[
              new Date(event.happened_at).toLocaleString(),
              ...event.target_ids,
            ].join(" · ")}
          </span>
        </p>
      ))}
    </section>
  );
}
