# GitHub sign-in

The website has dedicated `/sign-in` and `/sign-up` pages. Both support email/password and GitHub through the existing Supabase project. Successful authentication returns to `/dashboard/personal`.

## Production setup

1. Register a GitHub OAuth application for SurStor (or reuse the existing application if one is already configured):
   - Homepage: `https://www.surstor.net`
   - Authorization callback: `https://ccfkpseqqhuhrwakokol.supabase.co/auth/v1/callback`
2. In Supabase project `ccfkpseqqhuhrwakokol`, open Authentication → Sign In / Providers → GitHub. Enter the application's client ID and secret, enable GitHub, and save. Keep the secret in provider settings; never add it to the website, repository, or public environment variables.
3. Verify that Supabase's allowed redirect URLs include `https://www.surstor.net/dashboard/personal`. This website destination is different from the GitHub authorization callback above.
4. Publish the website changes, including the `/sign-in` and `/sign-up` Vercel rewrites.
5. In a fresh browser session, use Continue with GitHub, complete authorization, and verify that My usage opens. Check sign-out, returning sign-in, and cancellation. Do not request repository permissions for dashboard login.

Until the provider is enabled, the GitHub button displays an explanatory message and leaves email/password available. The production OAuth round trip still requires verification after activation.

## Existing workspaces

Existing browser sessions retain the `surstor-pilot-auth` storage key. Legacy guest workspaces can save an email/password login. They also have an explicit existing-account sign-in path that explains guest usage will not transfer and access may be lost. No automatic workspace merge is performed.

## Local verification

Run `npm run build` and `node --test tests/*.test.mjs`. Local Vite development can use the public Supabase URL and publishable key in ignored `.env.local`; private credentials are not needed. Production reads `/api/dashboard-config`.

OAuth callbacks are exchanged once through the shared authentication client. Callback codes and provider errors are removed from the address bar; failed authentication returns a generic, recoverable message.
