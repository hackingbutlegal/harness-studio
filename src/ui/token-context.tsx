"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { isTokenShaped, loadToken, saveToken, tokenFromHash } from "@/ui/session-token";

type TokenState = { token: string | null; setToken: (token: string | null) => void };

const TokenContext = createContext<TokenState>({ token: null, setToken: () => {} });

/**
 * Holds the session token for this tab. A `#token=` fragment (the link the server prints)
 * is read once, stored, and removed from the address bar.
 */
export function TokenProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(null);

  useEffect(() => {
    const fromHash = tokenFromHash(window.location.hash);
    if (fromHash !== null) {
      saveToken(fromHash);
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    setTokenState(fromHash ?? loadToken());
  }, []);

  const setToken = (next: string | null) => {
    saveToken(next);
    setTokenState(next);
  };
  return <TokenContext value={{ token, setToken }}>{children}</TokenContext>;
}

export function useToken(): TokenState {
  return useContext(TokenContext);
}

/** The header control: shows whether this tab can generate and run, and takes the token. */
export function TokenControl() {
  const { token, setToken } = useToken();
  const [draft, setDraft] = useState("");
  if (token !== null) {
    return (
      <div className="token token--set">
        <span>Token set for this tab</span>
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
        Read only. To generate or run checks, paste the token from the terminal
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
      <button type="submit" className="button" disabled={!isTokenShaped(value)}>
        Use token
      </button>
    </form>
  );
}
