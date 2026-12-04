-- PostgreSQL full-text search for contact names and email addresses.
-- Company names are matched separately in the search query because they live
-- on a joined table and cannot be part of this immutable expression index.
CREATE INDEX "Contact_search_idx" ON "public"."Contact"
USING GIN (
  to_tsvector(
    'simple',
    coalesce("firstName", '') || ' ' || coalesce("lastName", '') || ' ' || coalesce(email, '')
  )
);
