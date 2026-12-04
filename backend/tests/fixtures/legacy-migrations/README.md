# Legacy SQLite migration fixture

These are the three migrations from before the SQLite history was rewritten.
`backend/tests/legacyUpgrade.test.ts` applies them to a temporary database and
verifies that `scripts/deploy-sqlite.ts` upgrades the old history in place.

Do not update these files to the new schema.
