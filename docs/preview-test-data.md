# Preview test data

The notification Preview backend uses a dedicated SQLite file in the rootless Docker volume `seigan48-notify-preview-data`. It does not use Cloudflare D1 or Production Firebase/Firestore. Synthetic test subscriptions and notification history stay in that volume.

Do not run `migrations/push/preview_cleanup_test_data.sql` against the SQLite database; it is a legacy D1 cleanup script. The Preview API migrations are applied transactionally by the Node service at startup. To discard synthetic Preview state, first stop only `seigan48-notify-preview-api`, then remove only the named Preview volume with `seigan-qa docker volume rm seigan48-notify-preview-data`. Confirm the container name and volume before removal. Never run volume pruning or remove any other volume.

Automatic schedule delivery remains disabled until a dedicated Firebase Preview project, synthetic test users, Pages branch, backend, VAPID pair, and database isolation have all been verified. The default deployment has `PUSH_CRON_ENABLED=no`, `PUSH_DISPATCH_PAUSED=yes`, and `PUSH_PREVIEW_ISOLATION_VERIFIED=no`.

Browser IndexedDB and any user's Firebase/Firestore account data are outside the Docker volume and must not be bulk-cleared as Preview fixtures.
