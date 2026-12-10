# Upgrade a self-hosted Hearthroom database

Use your site's Wrangler configuration with its own `DB` ID. Back up that database before upgrading an existing site. For a populated database that has not completed the provider cutover, enable Hearthroom maintenance, drain active draft transfers, and set the existing `provider_cutover` setting to `true` in that database. Keep maintenance on until the command and readback finish. New databases can start without these settings.

```sh
npm run migrate:self-host -- --remote
```

Without `--remote` the command uses local D1. Use `--config path/to/wrangler.toml` if you keep a separate configuration. Keep the complete numbered SQL files from this checkout together in that config's migrations directory. For a local database with a custom Wrangler state path, pass the same `--persist-to` path used by `wrangler dev`.

The command applies the original numbered migrations through `0186_provider_columns.sql`, runs the archived provider-value cutover on remaining matching values, then applies `0187_review_reopen_metadata.sql` and any later migrations. Databases already converted skip the value write. A failed cutover leaves later migrations pending, so you can correct the reported error and run the same command again.

Before deploying over an existing site, set `AUTH_PREVIOUS_PROVIDER_NAMESPACE` to the original namespace used by that site. Keep its existing OAuth client ID in `ARKOLINK_CLIENT_ID`. If it has managed grants from a previous issuer, set `PREVIOUS_CREDENTIAL_AUDIENCE` and `PREVIOUS_PROVIDER_API_ORIGIN` to that issuer's original values. An unmanaged site with old browser grants uses `AUTH_BROWSER_LEGACY_ORIGIN` for the same-origin bridge. Keep those values in your deployment configuration and confirm the original grant still renews with its issuer.

While maintenance is active, use read-only D1 queries to check the card and account connection rows you recorded before upgrading. Deploy the updated site, clear `provider_cutover`, end maintenance, and verify those paths in the site. The command preserves the existing credential audience because those credentials still need the issuer that created them.
