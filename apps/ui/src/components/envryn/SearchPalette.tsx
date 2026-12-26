import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ArrowLeft, Search, X } from "lucide-react";
import { environmentLabel, isCodeName, type Secret } from "@/lib/envryn-data";
import { useSecretList } from "@/lib/use-vault";
import { applySearchFilter, describeFilter, isEmptyFilter } from "@/lib/search-filter";
import { cn } from "@/lib/utils";
import * as ipc from "@/lib/ipc";
import { iconForSecret } from "@/lib/secret-icons";
import { searchSecrets } from "@/lib/secret-search";
import { isAndroidClient } from "@/lib/platform";

/** How long typing must pause before a query is parsed into filters. */
const FILTER_DEBOUNCE_MS = 150;

export function SearchPalette({
  open,
  onOpenChange,
  onSelect,
}: Readonly<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSelect: (s: Secret) => void;
}>) {
  const secrets = useSecretList();
  const isAndroid = isAndroidClient();
  const [q, setQ] = React.useState("");
  const [cursor, setCursor] = React.useState(0);
  // Structured results for one specific query. Tagged with the query they
  // belong to, so a stale answer never shows under newer text.
  const [filtered, setFiltered] = React.useState<{
    query: string;
    results: Secret[];
    description: string;
  } | null>(null);

  React.useEffect(() => {
    if (open) {
      setQ("");
      setCursor(0);
      setFiltered(null);
    }
  }, [open]);

  const substringResults = React.useMemo(() => searchSecrets(secrets, q), [q, secrets]);
  const trimmed = q.trim();

  /**
   * Plain name matching is instant and usually enough. Only when it finds
   * nothing is the query parsed into filters ("production database" ->
   * environment + kind). That parse is rule-based in Rust and answers in
   * well under a millisecond; the short debounce just avoids one call per
   * keystroke. A failed parse quietly leaves the plain results in place.
   */
  React.useEffect(() => {
    if (!trimmed || substringResults.length > 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      ipc
        .searchParseQuery(trimmed)
        .then((filter) => {
          if (cancelled || isEmptyFilter(filter)) return;
          setFiltered({
            query: trimmed,
            results: applySearchFilter(secrets, filter),
            description: describeFilter(filter),
          });
          setCursor(0);
        })
        .catch(() => {
          // Plain matching already answered; nothing else to show.
        });
    }, FILTER_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmed, substringResults.length, secrets]);

  const usingFilter = substringResults.length === 0 && filtered?.query === trimmed;
  const results = usingFilter && filtered ? filtered.results : substringResults;

  const listId = React.useId();
  const optionId = (index: number) => `${listId}-${index}`;
  const listRef = React.useRef<HTMLUListElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    listRef.current?.children[cursor]?.scrollIntoView?.({ block: "nearest" });
  }, [cursor]);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <DialogPrimitive.Content
          style={
            isAndroid
              ? {
                  inset: 0,
                  width: "100vw",
                  maxWidth: "100vw",
                  transform: "none",
                  translate: "none",
                }
              : undefined
          }
          className="fixed left-1/2 top-[14%] z-50 w-full max-w-[600px] -translate-x-1/2 overflow-hidden rounded-xl border border-border-strong bg-surface shadow-[0_24px_64px_-16px_rgba(0,0,0,0.7)] phone:inset-0 phone:flex phone:max-w-none phone:translate-x-0 phone:flex-col phone:rounded-none phone:border-0 phone:bg-background phone:pt-[env(safe-area-inset-top)]"
        >
          <DialogPrimitive.Title className="sr-only">Search</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Type to find a secret, then use the arrow keys and Enter to open it.
          </DialogPrimitive.Description>
          <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 phone:gap-1 phone:px-1">
            <Search className="size-4 shrink-0 text-subtle-foreground phone:hidden" />
            <DialogPrimitive.Close
              aria-label="Close search"
              className="hidden size-12 shrink-0 items-center justify-center rounded-md text-muted-foreground phone:inline-flex"
            >
              <ArrowLeft className="size-6" />
            </DialogPrimitive.Close>
            <input
              ref={inputRef}
              autoFocus
              role="combobox"
              aria-label="Search the vault"
              aria-expanded={results.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={results.length > 0 ? optionId(cursor) : undefined}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setCursor(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setCursor((c) => Math.max(0, Math.min(c + 1, results.length - 1)));
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setCursor((c) => Math.max(c - 1, 0));
                  return;
                }
                if (e.key !== "Enter") return;
                e.preventDefault();
                if (results[cursor]) {
                  onSelect(results[cursor]);
                  onOpenChange(false);
                }
              }}
              placeholder="Search by name, project, or type"
              className="h-12 min-w-0 flex-1 bg-transparent text-base placeholder:text-subtle-foreground focus:outline-none phone:h-16"
            />
            <span className="kbd shrink-0 phone:hidden">Esc</span>
            {q && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setQ("");
                  setCursor(0);
                  inputRef.current?.focus();
                }}
                className="hidden size-12 shrink-0 items-center justify-center rounded-md text-muted-foreground phone:inline-flex"
              >
                <X className="size-5" />
              </button>
            )}
          </div>

          {usingFilter && filtered && results.length > 0 && (
            <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
              Filtered by {filtered.description}
            </p>
          )}

          {results.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-base font-semibold [overflow-wrap:anywhere]" role="status">
                {trimmed ? `No results for “${trimmed}”` : "No secrets yet"}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {trimmed
                  ? "Try a name, project, tag, or words like “production database”."
                  : "Secrets you add can be found here."}
              </p>
            </div>
          ) : (
            <ul
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label="Results"
              className="max-h-[min(420px,56vh)] overflow-y-auto overscroll-contain p-1.5 phone:max-h-none phone:flex-1 phone:p-0"
            >
              {results.map((s, i) => (
                // Focus stays in the search box, which has the key handling.
                <li
                  key={s.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === cursor}
                  // Not "enter": scrolling with the arrow keys slides rows under
                  // a resting pointer, and that must not steal the cursor.
                  onMouseMove={() => setCursor(i)}
                  onClick={() => {
                    onSelect(s);
                    onOpenChange(false);
                  }}
                  className={cn(
                    "flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-md px-3 text-left text-sm phone:min-h-(--row) phone:gap-4 phone:rounded-none phone:px-4 phone:active:bg-surface-2",
                    // There are no arrow keys to follow on a phone.
                    i === cursor && "bg-surface-3 phone:bg-transparent",
                  )}
                >
                  {React.createElement(iconForSecret(s), {
                    className: "size-4 shrink-0 text-subtle-foreground phone:size-6",
                  })}
                  <span className="flex min-w-0 flex-1 items-center gap-4 phone:flex-col phone:items-stretch phone:gap-0">
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate",
                        isCodeName(s) ? "font-mono" : "font-semibold phone:text-base",
                      )}
                    >
                      {s.name}
                    </span>
                    <span className="max-w-[45%] shrink-0 truncate text-muted-foreground phone:max-w-none phone:text-xs">
                      {[s.project, s.environment === "—" ? "" : environmentLabel(s.environment)]
                        .filter(Boolean)
                        .join(", ") || s.type}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
