-- Existing accounts predate the verification gate. New signups start
-- unverified and must confirm their address before creating/joining a workspace.
UPDATE "User" SET "emailVerified" = true WHERE "emailVerified" = false;
