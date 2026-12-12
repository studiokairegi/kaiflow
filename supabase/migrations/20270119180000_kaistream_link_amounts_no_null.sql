-- Donation links: a suggested-amount list may not contain NULL.
--
-- save_donation_link range-checks every amount with "if x < lo or x > hi". A NULL element makes both comparisons NULL (not true), so it
-- passed and was stored. The public donation page already ignores such entries (publicSuggestedAmounts) and the dashboard form no longer
-- sends them (Phase B audit, B-8); this closes the hole in the table itself, so no caller can ever store one.
--
-- Purely additive and declarative: one data cleanup, one CHECK constraint. No function is redefined.

-- 1. Remove NULL elements from any existing list. A list that was ONLY nulls becomes "no custom amounts" (NULL), which the
--    existing 1-to-8 length check allows and the public page treats as "use the creator's defaults".
update kaistream.donation_links
   set suggested_amounts = nullif(array_remove(suggested_amounts, null), '{}')
 where suggested_amounts is not null
   and cardinality(array_remove(suggested_amounts, null)) <> cardinality(suggested_amounts);

-- 2. Only now add the constraint (after the cleanup, or it would fail on exactly the rows it is about).
alter table kaistream.donation_links
  add constraint donation_links_suggested_no_null_chk
  check (suggested_amounts is null or cardinality(array_remove(suggested_amounts, null)) = cardinality(suggested_amounts));
