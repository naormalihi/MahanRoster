-- =============================================================================
-- Officers in חובה (2.83.0): not only the academics – every officer rank (מוביל, אקדמאי, בכיר:
-- the ranks tagged "מובילים") is placed and measured with the קבע while in חובה, as 2.80 did for the
-- academics. Derived from the rank's populations, so there is nothing to keep in sync.
-- =============================================================================

alter table ranks drop column if exists balance_with_career;
alter table ranks add column balance_with_career boolean
  generated always as ('officer' = any (population_tags)) stored;
