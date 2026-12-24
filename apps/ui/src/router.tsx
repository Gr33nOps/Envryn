import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";

import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // The vault is local. There is no network latency to hide and no
        // shared cache to go stale behind our back, so refetching on window
        // focus only produces redundant IPC round-trips.
        refetchOnWindowFocus: false,
        retry: false,
        staleTime: Infinity,
      },
      // Do not keep the arguments of finished mutations around. See the note
      // at the top of lib/use-vault.ts.
      mutations: { gcTime: 0 },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
  });

  return router;
};

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
