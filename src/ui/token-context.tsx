"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { TOKEN_REJECTED_EVENT } from "@/ui/api";
import { isTokenShaped, loadToken, saveToken, tokenFromHash } from "@/ui/session-token";

type TokenState = {
  token: string | null;
  /** True after the server refused the last token; cleared when a new one is set. */
  rejected: boolean;
  setToken: (token: string | null) => void;
};

const TokenContext = createContext<TokenState>({
  token: null,
  rejected: false,
  setToken: () => {},
});

/**
 * Holds the session token for this tab. A `#token=` fragment (the link the server prints)
 * is read once, stored, and removed from the address bar. A token the server rejects is
 * dropped, so the header asks for a new one instead of claiming the tab can write.
 */
export function TokenProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);

  useEffect(() => {
    const fromHash = tokenFromHash(window.location.hash);
    setTokenState(fromHash ?? loadToken());
    if (fromHash === null) return;
    saveToken(fromHash);
    // Effects run children first, so this runs before the app router installs its patched
    // `history.replaceState`. Stripping the fragment now leaves the router holding the old
    // URL, and its next state update writes the fragment back. Deferring one task lets the
    // patched call update the router's URL as well.
    const timer = setTimeout(() => {
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, "", pathname + search);
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const drop = () => {
      saveToken(null);
      setTokenState(null);
      setRejected(true);
    };
    window.addEventListener(TOKEN_REJECTED_EVENT, drop);
    return () => window.removeEventListener(TOKEN_REJECTED_EVENT, drop);
  }, []);

  const setToken = (next: string | null) => {
    saveToken(next);
    setTokenState(next);
    setRejected(false);
  };
  return <TokenContext value={{ token, rejected, setToken }}>{children}</TokenContext>;
}

export function useToken(): TokenState {
  return useContext(TokenContext);
}

/** The header control: shows whether this tab can generate and run, and takes the token. */
export function TokenControl() {
  const { token, rejected, setToken } = useToken();
  const [draft, setDraft] = useState("");
  if (token !== null) {
    return (
      <div className="token token--set">
        <span className="pill pill--ready">
          <span className="dot" />
          Ready to run
        </span>
        <button type="button" className="button button--quiet" onClick={() => setToken(null)}>
          Forget token
        </button>
      </div>
    );
  }
  const value = draft.trim();
  return (
    <form
      className="token"
      onSubmit={(event) => {
        event.preventDefault();
        if (isTokenShaped(value)) setToken(value);
      }}
    >
      <label htmlFor="token-input">
        {rejected
          ? "The server did not accept the token. Paste the one the running server printed"
          : "Read only. To generate or run checks, paste the token from the terminal"}
      </label>
      <input
        id="token-input"
        className="input input--mono"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="64 hex characters"
        autoComplete="off"
        spellCheck={false}
      />
      <button type="submit" className="button button--quiet" disabled={!isTokenShaped(value)}>
        Use token
      </button>
    </form>
  );
}
