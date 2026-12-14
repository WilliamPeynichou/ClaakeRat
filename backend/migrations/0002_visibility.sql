-- Fiches uploaded before this migration were served by share link: they stay public.
ALTER TABLE fiches
    ADD COLUMN visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('private', 'public'));
