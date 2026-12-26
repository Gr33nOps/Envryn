import * as React from "react";
import { FileInput, Plus, Search } from "lucide-react";
import {
  categories,
  environmentLabel,
  environmentOrder,
  findCategory,
  type Category,
  type Secret,
} from "@/lib/envryn-data";
import { useSecretList } from "@/lib/use-vault";
import { HeaderAction, PageHeader } from "./PageHeader";
import { SecretList } from "./SecretList";
import { Button, Chips, EmptyState, SearchField, Select } from "./ui";
import { useVaultUI } from "./vault-context";

type Sort = "newest" | "oldest" | "name";

const filters = [
  { value: "all", label: "All" },
  ...Object.entries(categories).map(([value, category]) => ({ value, label: category.label })),
];

function compare(sort: Sort) {
  return (a: Secret, b: Secret) => {
    if (sort === "name") return a.name.localeCompare(b.name);
    // IDs are made in order, so they sort by when a secret was added.
    return sort === "newest" ? b.id.localeCompare(a.id) : a.id.localeCompare(b.id);
  };
}

/**
 * The list of secrets: all of them, or those of one category.
 *
 * A PC has the categories in its sidebar and filters by typing. A phone has
 * them as a row of chips here, and searches from the app bar.
 */
export function SecretsPage({ category }: Readonly<{ category?: Category }>) {
  const { openAdd, openImport, openSearch } = useVaultUI();
  const secrets = useSecretList();
  const [filter, setFilter] = React.useState("all");
  const [query, setQuery] = React.useState("");
  const [environment, setEnvironment] = React.useState("all");
  const [sort, setSort] = React.useState<Sort>("newest");

  const all = React.useMemo(
    () => (category ? secrets.filter((secret) => category.types.includes(secret.type)) : secrets),
    [category, secrets],
  );
  const items = React.useMemo(() => {
    const words = query.trim().toLowerCase();
    const types = findCategory(filter)?.types;
    return all
      .filter((secret) => !types || types.includes(secret.type))
      .filter((secret) => environment === "all" || secret.environment === environment)
      .filter((secret) =>
        [
          secret.name,
          secret.project,
          secret.environment,
          secret.type,
          secret.provider ?? "",
          ...(secret.tags ?? []),
        ]
          .join(" ")
          .toLowerCase()
          .includes(words),
      )
      .sort(compare(sort));
  }, [all, environment, filter, query, sort]);

  const presetType = category?.types[0];
  const add = () => openAdd(presetType ? { type: presetType } : undefined);
  const title = category?.label ?? "Secrets";

  if (all.length === 0) {
    return (
      <>
        <PageHeader title={title} />
        <EmptyState
          title={category ? `Nothing in ${category.label} yet` : "No secrets yet"}
          body={
            category?.description ??
            "Add an API key, password, or note. If you have a .env file, import it and Envryn sorts the values for you."
          }
          action={
            <>
              <Button variant="primary" onClick={add}>
                <Plus />
                Add secret
              </Button>
              {!category && (
                <Button onClick={() => openImport()}>
                  <FileInput />
                  Import .env
                </Button>
              )}
            </>
          }
        />
      </>
    );
  }

  return (
    <div className="[--list-top:calc(var(--header)+var(--toolbar))]">
      <PageHeader
        title={title}
        count={all.length}
        action={{ label: "Add secret", icon: Plus, onClick: add }}
      >
        <HeaderAction
          label="Search"
          icon={Search}
          onClick={openSearch}
          className="hidden phone:inline-flex"
        />
        {!category && (
          <HeaderAction label="Import .env" icon={FileInput} onClick={() => openImport()} />
        )}
      </PageHeader>

      {!category && (
        <Chips
          label="Filter by type"
          items={filters}
          value={filter}
          onChange={setFilter}
          className="hidden px-(--gutter) py-1 phone:flex"
        />
      )}

      <div className="@container sticky top-(--header) z-10 bg-background px-(--gutter) phone:@container-normal phone:static">
        <div className="flex h-(--toolbar) items-start gap-2 @max-[480px]:h-auto @max-[480px]:flex-wrap @max-[480px]:pb-3 phone:h-auto phone:items-center phone:py-1">
          <SearchField
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by name, project, or tag"
            className="min-w-0 max-w-[340px] flex-1 @max-[480px]:max-w-none @max-[480px]:basis-full phone:hidden"
          />
          <p className="hidden flex-1 text-sm text-muted-foreground phone:block">
            {items.length === all.length ? items.length : `${items.length} of ${all.length}`}
          </p>
          <Select
            quiet
            aria-label="Filter by environment"
            value={environment}
            onChange={(event) => setEnvironment(event.target.value)}
            className="ml-auto w-[160px] @max-[480px]:flex-1 phone:ml-0"
          >
            <option value="all">All environments</option>
            {environmentOrder.map((env) => (
              <option key={env} value={env}>
                {environmentLabel(env)}
              </option>
            ))}
          </Select>
          <Select
            quiet
            aria-label="Sort secrets"
            value={sort}
            onChange={(event) => setSort(event.target.value as Sort)}
            className="w-[132px] phone:w-auto"
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">By name</option>
          </Select>
        </div>
      </div>

      {items.length === 0 ? (
        <EmptyState
          title={query ? `No results for “${query}”` : "No secrets match these filters"}
          body={query ? "Try another name, project, or tag." : undefined}
          action={
            <Button
              onClick={() => {
                setQuery("");
                setFilter("all");
                setEnvironment("all");
              }}
            >
              {query ? "Clear search" : "Clear filters"}
            </Button>
          }
        />
      ) : (
        <SecretList items={items} />
      )}
    </div>
  );
}
