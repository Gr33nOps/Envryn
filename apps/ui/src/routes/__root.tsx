import type * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Outlet, Link, createRootRouteWithContext, useRouter } from "@tanstack/react-router";
import { Toaster } from "sonner";
import { TitleBar } from "@/components/envryn/TitleBar";
import { buttonVariants } from "@/components/envryn/button-styles";
import { Button } from "@/components/envryn/ui";
import { ResizeBorders } from "@/components/envryn/ResizeBorders";

function Message({
  title,
  body,
  action,
}: Readonly<{ title: string; body: string; action: React.ReactNode }>) {
  return (
    <main className="flex h-full flex-col items-center justify-center px-6 text-center">
      <h1 className="heading text-lg">{title}</h1>
      <p className="mt-1.5 max-w-[44ch] text-sm text-muted-foreground">{body}</p>
      <div className="mt-5">{action}</div>
    </main>
  );
}

function NotFoundComponent() {
  return (
    <Message
      title="There is nothing here"
      body="This page does not exist. Your vault is unaffected."
      action={
        <Link to="/vault" className={buttonVariants({ variant: "primary" })}>
          Go to your secrets
        </Link>
      }
    />
  );
}

/**
 * Root error boundary.
 *
 * Deliberately does not render `error.message`. A vault error can carry a
 * record name, a file path, or a fragment of a decrypted value, and the error
 * screen is exactly the surface a user screenshots and pastes into a chat.
 * The detail goes to the console for local debugging and no further -- Envryn
 * uploads nothing (see THREAT_MODEL.md, V-10).
 */
function ErrorComponent({ error, reset }: Readonly<{ error: unknown; reset: () => void }>) {
  console.error(error);
  const router = useRouter();

  return (
    <Message
      title="This screen did not load"
      body="Your vault is unaffected and stays encrypted. Try again, or lock and reopen Envryn."
      action={
        <Button
          variant="primary"
          onClick={() => {
            void router.invalidate();
            reset();
          }}
        >
          Try again
        </Button>
      }
    />
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      <div className="flex h-dvh flex-col overflow-hidden">
        <TitleBar />
        <div className="min-h-0 flex-1">
          {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
          <Outlet />
        </div>
      </div>
      <ResizeBorders />
      <Toaster
        // Not the right corner: that is where the open secret has Edit and Delete.
        position="bottom-center"
        duration={2600}
        toastOptions={{
          unstyled: true,
          classNames: {
            toast:
              "flex w-[320px] flex-col gap-0.5 rounded-lg border border-border-strong bg-surface-3 px-4 py-3 shadow-[0_16px_32px_-12px_rgba(0,0,0,0.8)]",
            title: "text-sm font-semibold text-foreground",
            description: "text-xs text-muted-foreground [overflow-wrap:anywhere]",
          },
        }}
      />
    </QueryClientProvider>
  );
}
