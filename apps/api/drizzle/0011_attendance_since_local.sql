-- attendance_since (0010) defaulted to the UTC date; use each organization's own local date instead.
UPDATE "organizations" SET "attendance_since" = (now() AT TIME ZONE "timezone")::date;
