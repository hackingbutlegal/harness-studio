"use client";

import { useCallback, useEffect, useState } from "react";

import { errorText } from "@/ui/api";

export type Loaded<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: T };

/** Loads `fetcher` on mount and whenever `reload` is called; keeps the last data while reloading. */
export function useLoad<T>(fetcher: () => Promise<T>): [Loaded<T>, () => void] {
  const [state, setState] = useState<Loaded<T>>({ status: "loading" });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    fetcher().then(
      (data) => live && setState({ status: "ready", data }),
      (error: unknown) => live && setState({ status: "error", message: errorText(error) }),
    );
    return () => {
      live = false;
    };
  }, [fetcher, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return [state, reload];
}
