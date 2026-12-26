import { createFileRoute, notFound } from "@tanstack/react-router";
import { SecretsPage } from "@/components/envryn/SecretsPage";
import { findCategory } from "@/lib/envryn-data";

export const Route = createFileRoute("/vault/category/$categoryId")({
  loader: ({ params }) => {
    const category = findCategory(params.categoryId);
    if (!category) throw notFound();
    return category;
  },
  component: CategoryView,
});

function CategoryView() {
  const category = Route.useLoaderData();
  // A new page each time, so one category's filter does not follow to the next.
  return <SecretsPage key={category.label} category={category} />;
}
