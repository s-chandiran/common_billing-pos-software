-- 048_signup_verification_sent_at.sql
-- When the provider ACCEPTED the code message (SMTP / Meta Graph returned success). NULL when
-- the notification gate was closed or delivery failed. Acceptance is not proof of arrival.
--
-- sendSignupCode() now counts only rows with sent_at set toward the 5/hour and 10/day caps,
-- so an attacker cannot exhaust an owner's quota with sends that never reach anyone, and a
-- failed delivery does not cost the owner an attempt. The 60 s cooldown still counts every
-- issued row (it is also the in-flight guard while a send is running).
--
-- Existing rows predate the column; they were all counted before, so they keep counting.

ALTER TABLE signup_verifications ADD COLUMN sent_at VARCHAR(32) NULL AFTER consumed_at;

UPDATE signup_verifications SET sent_at = created_at WHERE sent_at IS NULL;
