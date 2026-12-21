CREATE TABLE "WriteRateLimitCounter" (
    "bucket" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL CHECK ("keyHash" ~ '^[0-9a-f]{64}$'),
    "hitsMs" BIGINT[] NOT NULL CHECK (cardinality("hitsMs") BETWEEN 1 AND 60),
    "expiresAtMs" BIGINT NOT NULL,
    CONSTRAINT "WriteRateLimitCounter_pkey" PRIMARY KEY ("bucket", "keyHash")
);

CREATE INDEX "WriteRateLimitCounter_bucket_expiresAtMs_idx"
ON "WriteRateLimitCounter" ("bucket", "expiresAtMs");

CREATE FUNCTION reqcore_check_write_rate_limit(
    p_bucket TEXT,
    p_key_hash TEXT,
    p_max_requests INTEGER,
    p_window_ms BIGINT,
    p_max_keys INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    saturated BOOLEAN,
    remaining INTEGER,
    reset_at_ms BIGINT,
    now_ms BIGINT
)
LANGUAGE plpgsql VOLATILE
SET lock_timeout = '2s'
SET search_path FROM CURRENT
AS $$
DECLARE
    current_ms BIGINT;
    recent_hits BIGINT[];
    first_expiry_ms BIGINT;
    latest_hit_ms BIGINT;
BEGIN
    -- Each statement after the lock must see the previous holder's committed changes.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Write rate limiting requires read committed isolation';
    END IF;
    IF p_max_requests NOT BETWEEN 1 AND 60 OR p_window_ms < 1000 OR p_max_keys NOT BETWEEN 1 AND 5000 THEN
        RAISE EXCEPTION 'Invalid write rate limit policy';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('reqcore.write-rate-limit.v1'), hashtext(p_bucket));

    current_ms := floor(extract(epoch FROM clock_timestamp()) * 1000)::BIGINT;
    DELETE FROM "WriteRateLimitCounter"
    WHERE "bucket" = p_bucket AND "expiresAtMs" <= current_ms;

    SELECT ARRAY(
        SELECT hit_ms
        FROM unnest(counter."hitsMs") AS hit(hit_ms)
        WHERE hit_ms > current_ms - p_window_ms
        ORDER BY hit_ms
    )
    INTO recent_hits
    FROM "WriteRateLimitCounter" AS counter
    WHERE counter."bucket" = p_bucket AND counter."keyHash" = p_key_hash;

    IF NOT FOUND THEN
        SELECT min("expiresAtMs")
        INTO first_expiry_ms
        FROM "WriteRateLimitCounter"
        WHERE "bucket" = p_bucket
        HAVING count(*) >= p_max_keys;

        IF FOUND THEN
            RETURN QUERY SELECT false, true, 0, first_expiry_ms, current_ms;
            RETURN;
        END IF;
        recent_hits := ARRAY[]::BIGINT[];
    END IF;

    IF cardinality(recent_hits) >= p_max_requests THEN
        RETURN QUERY SELECT false, false, 0, recent_hits[1] + p_window_ms, current_ms;
        RETURN;
    END IF;

    latest_hit_ms := greatest(current_ms, recent_hits[cardinality(recent_hits)]);
    recent_hits := array_append(recent_hits, current_ms);
    INSERT INTO "WriteRateLimitCounter" ("bucket", "keyHash", "hitsMs", "expiresAtMs")
    VALUES (p_bucket, p_key_hash, recent_hits, latest_hit_ms + p_window_ms)
    ON CONFLICT ("bucket", "keyHash") DO UPDATE
    SET "hitsMs" = EXCLUDED."hitsMs", "expiresAtMs" = EXCLUDED."expiresAtMs";

    RETURN QUERY
        SELECT true, false, p_max_requests - cardinality(recent_hits),
            least(current_ms, recent_hits[1]) + p_window_ms, current_ms;
END;
$$;
