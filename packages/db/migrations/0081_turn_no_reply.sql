-- A turn that finished without a reply reaching the person waiting for one (every reply tool
-- refused or failed, or none called) ends 'no_reply'; the worker sends a fixed fallback (ADR-0006).
ALTER TYPE "app"."turn_status" ADD VALUE 'no_reply';
