# GitHub App setup (one time, by the site owner)

Users sign in with GitHub and choose which repositories RankPilot may open pull requests on, the same way other GitHub integrations work.

1. GitHub > Settings > Developer settings > GitHub Apps > **New GitHub App**.
2. Name it (for example "RankPilot"). Homepage URL: your site address.
3. **Callback URL**: `<PUBLIC_BASE_URL>/api/v1/github/callback`
4. Tick **Request user authorization (OAuth) during installation**. Untick **Expire user authorization tokens** if offered, and leave **Webhook** unticked.
5. **Setup URL**: the same callback URL, and tick **Redirect on update**.
6. Repository permissions: **Contents: Read and write**, **Pull requests: Read and write**, **Metadata: Read-only**. For the
   closed loop's automatic merge also: **Commit statuses: Read-only**, **Checks: Read-only** (the build) and **Deployments:
   Read-only** (the preview check). Nothing else. After adding permissions to an existing app, accept them on the
   installation (GitHub sends the owner a request).
7. Where can this app be installed: **Any account** for many users.
8. Create the app, then copy: App ID, the app's slug (the name in its URL), Client ID. Generate a **client secret** and a **private key** (.pem download).
9. Put them in `.env`: `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, plus `SESSION_SECRET` (any long random string) and `PUBLIC_BASE_URL`.
10. Restart. `GET /api/v1/github/status` should show `"configured": true`.

Never commit the private key or the client secret.
