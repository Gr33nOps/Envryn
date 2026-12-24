# Routes

TanStack Router with file-based routing. Every `.tsx` file here is a screen, and
`src/routeTree.gen.ts` is generated from them, so do not edit that file by hand.
There is no server: the app is a client-side bundle inside a Tauri window.

| File                             | Screen                                                    |
| -------------------------------- | --------------------------------------------------------- |
| `__root.tsx`                     | App shell: title bar, toasts, error and not-found screens |
| `index.tsx`                      | Unlock, first-time setup, and joining an existing vault   |
| `vault/route.tsx`                | Layout for everything behind the lock                     |
| `vault/index.tsx`                | All secrets                                               |
| `vault/category/$categoryId.tsx` | One category of secrets                                   |
| `vault/projects/`                | Project list and project details                          |
| `vault/devices.tsx`              | Trusted devices and pairing                               |
| `vault/sync.tsx`                 | Sync and conflicts                                        |
| `vault/backup.tsx`               | Backup and restore                                        |
| `vault/settings.tsx`             | Settings                                                  |
