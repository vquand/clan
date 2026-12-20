-- Each clan's own picture (a small data URL or an HTTP(S)/local path); the PWA icon stays the app icon.
ALTER TABLE clans ADD COLUMN avatar_image_url TEXT;
