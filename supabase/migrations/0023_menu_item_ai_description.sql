-- Track whether menu_items description was AI-generated during menu import

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS description_is_ai boolean NOT NULL DEFAULT false;
