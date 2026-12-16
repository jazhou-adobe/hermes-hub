import { useEffect, useState } from "react";

/** A tiny History-API router for the Command Center routes: /, /rounds/:id, /reviews, /reviews/:id, /sparks, /sparks/:id, /log, /agents, /settings. */
export type Route =
  | { name: "feed" }
  | { name: "round"; id: string }
  | { name: "reviews" }
  | { name: "review"; id: string }
  | { name: "sparks" }
  | { name: "spark"; id: string }
  | { name: "log" }
  | { name: "agents" }
  | { name: "settings" }
  | { name: "not-found" };

function normalize(path: string): string {
  return path.replace(/\/+$/, "") || "/";
}

/** Parses a path; a `?query` (the viewer's `?at=page/state`) is ignored here and read by the page itself. */
export function parseRoute(path: string): Route {
  const p = normalize(path.split("?")[0]!);
  if (p === "/") return { name: "feed" };
  if (p === "/log") return { name: "log" };
  if (p === "/agents") return { name: "agents" };
  if (p === "/settings") return { name: "settings" };
  if (p === "/reviews") return { name: "reviews" };
  if (p === "/sparks") return { name: "sparks" };
  const round = /^\/rounds\/([^/]+)$/.exec(p);
  if (round) return { name: "round", id: decodeURIComponent(round[1]!) };
  const review = /^\/reviews\/([^/]+)$/.exec(p);
  if (review) return { name: "review", id: decodeURIComponent(review[1]!) };
  const spark = /^\/sparks\/([^/]+)$/.exec(p);
  if (spark) return { name: "spark", id: decodeURIComponent(spark[1]!) };
  return { name: "not-found" };
}

let current = normalize(location.pathname);
const listeners = new Set<() => void>();

function set(path: string): void {
  current = normalize(path);
  for (const listener of listeners) listener();
}

window.addEventListener("popstate", () => set(location.pathname));

/** `replace` swaps the current history entry (a redirect, e.g. a latest Revision's `/rounds/<id>` to its viewer). */
export function navigate(path: string, replace = false): void {
  if (normalize(path) === current) return;
  if (replace) history.replaceState({}, "", path);
  else history.pushState({}, "", path);
  set(path);
  window.scrollTo(0, 0);
}

export function usePath(): string {
  const [path, setPath] = useState(current);
  useEffect(() => {
    const listener = () => setPath(current);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return path;
}

/** A click handler for in-app links: plain left clicks navigate in place; modified clicks behave as usual. */
export function linkClick(to: string) {
  return (e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; button: number; preventDefault(): void }) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(to);
  };
}
