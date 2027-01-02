"use client";
import { useEffect, useState } from "react";
import { Brand, Theme } from "@/components/Frame";
import { api } from "@/lib/client";
import { broadcastGuestIdentityChange } from "@/lib/guest-identity-signal";
export default function Auth() {
  const [signup, set] = useState(false),
    [message, tell] = useState(""),
    [busy, lock] = useState(false),
    [token, link] = useState("");
  useEffect(() => {
    link(new URLSearchParams(location.hash.slice(1)).get("token") || "");
    history.replaceState(null, "", "/auth");
  }, []);
  return (
    <div className="authPage">
      <header>
        <Brand />
        <Theme />
      </header>
      <div className="welcome">
        <div>
          <small>Your private journal</small>
          <h1>
            What deserves
            <br />
            your time?
          </h1>
          <p>Connect the days you live to the promises you make.</p>
        </div>
        <form
          className="panel"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const action = token
              ? "consume"
              : (e.nativeEvent as SubmitEvent).submitter?.id === "magic"
                ? "magic"
                : signup
                  ? "signup"
                  : "login";
            lock(true);
            try {
              const result = await api(action, {
                ...Object.fromEntries(form),
                token,
              });
              if (result.message) tell(result.message);
              else {
                broadcastGuestIdentityChange();
                location.replace("/dashboard");
              }
            } catch (err) {
              tell(String(err));
              link("");
            } finally {
              lock(false);
            }
          }}
        >
          <h2>
            {token
              ? "Email sign-in"
              : signup
                ? "Create your journal"
                : "Welcome back"}
          </h2>
          {!token && (
            <>
              <label>
                Email
                <input
                  type="email"
                  name="email"
                  required
                  autoComplete="email"
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  name="password"
                  minLength={8}
                  autoComplete={signup ? "new-password" : "current-password"}
                  placeholder="8 or more characters"
                />
              </label>
            </>
          )}
          <button className="primary" disabled={busy}>
            {token ? "Continue" : signup ? "Sign up" : "Sign in"}
          </button>
          {!token && (
            <>
              <button
                type="button"
                onClick={() => {
                  set(!signup);
                  tell("");
                }}
              >
                {signup ? "Use existing account" : "Create account"}
              </button>
              <button id="magic" formNoValidate disabled={busy}>
                Email a magic link
              </button>
            </>
          )}
          <p role="status">{message}</p>
        </form>
      </div>
    </div>
  );
}
